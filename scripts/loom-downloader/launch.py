import argparse
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

from discover import space_id
from download import (
    add_download_args,
    load_videos,
    prepare_session,
    read_inventory,
    read_session_cookies,
    report,
    run,
    workspace_prefix,
)
from google.api_core.exceptions import GoogleAPIError, PreconditionFailed
from google.auth.exceptions import DefaultCredentialsError
from google.cloud import storage
from loom_api import DownloadError

DIRECTORY = Path(__file__).resolve().parent
SECRET_MOUNT = "/secrets/loom/session.json"


def gcloud(project, *arguments, **kwargs):
    return subprocess.run(
        ["gcloud", f"--project={project}", "--quiet", *arguments], check=True, **kwargs
    )


def upload_session(project, workspace, service_account, path):
    contents = json.dumps(
        {"cookies": read_session_cookies(path)}, sort_keys=True
    ).encode()
    fingerprint = hashlib.sha256(workspace.encode() + b"\0" + contents).hexdigest()[:20]
    name = f"fresh-loom-session-{fingerprint}"
    try:
        gcloud(project, "secrets", "describe", name, capture_output=True, text=True)
    except subprocess.CalledProcessError as error:
        if "NOT_FOUND" not in error.stderr and "was not found" not in error.stderr:
            raise DownloadError("Could not check the Secret Manager session") from error
        gcloud(
            project,
            "secrets",
            "create",
            name,
            "--replication-policy=automatic",
            "--data-file=-",
            input=contents,
            stdout=subprocess.DEVNULL,
        )
    gcloud(
        project,
        "secrets",
        "add-iam-policy-binding",
        name,
        f"--member=serviceAccount:{service_account}",
        "--role=roles/secretmanager.secretAccessor",
        stdout=subprocess.DEVNULL,
    )
    return name


def launch(args):
    prefix = workspace_prefix(args.workspace)
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{1,221}[a-z0-9]", args.bucket):
        raise DownloadError("Provide a GCS bucket name without gs://")
    bucket = storage.Client(project=args.project).bucket(args.bucket)
    if args.csv:
        inventory = args.csv.read_text(encoding="utf-8-sig")
        read_inventory(
            inventory,
            args.workspace,
            args.id_column,
            args.owner_column,
            args.title_column,
        )
    elif not (args.discover_spaces or args.space):
        videos = load_videos(args, bucket, prefix)
    task_args = [
        "--id-column",
        args.id_column,
        "--owner-column",
        args.owner_column,
        "--title-column",
        args.title_column,
    ]
    if args.limit is not None:
        task_args.extend(("--limit", str(args.limit)))
    if args.discover_spaces:
        task_args.append("--discover-spaces")
    elif args.space:
        for space in dict.fromkeys(map(space_id, args.space)):
            task_args.extend(("--space", space))
    elif args.video:
        for video in videos:
            task_args.extend(("--video", video.id))
    elif not args.csv:
        task_args.extend(
            (
                "--inventory",
                args.inventory or os.environ.get("LOOM_INVENTORY", "inventory.csv"),
            )
        )

    session_file = prepare_session(args)
    if args.csv:
        name = f"inventory-{hashlib.sha256(inventory.encode()).hexdigest()[:24]}.csv"
        blob = bucket.blob(f"{prefix}/{name}")
        try:
            blob.upload_from_string(
                inventory, content_type="text/csv", if_generation_match=0
            )
        except PreconditionFailed:
            if blob.download_as_text() != inventory:
                raise DownloadError(
                    "Staged inventory conflicts with this CSV"
                ) from None
        task_args.extend(("--inventory", name))

    secret = upload_session(
        args.project, args.workspace, args.service_account, session_file
    )
    key = hashlib.sha256(
        f"{args.project}/{args.region}/{args.bucket}/{args.workspace}".encode()
    )
    job = f"fresh-loom-download-{key.hexdigest()[:12]}"
    delimiter = "|~|"
    if any(delimiter in entry for entry in task_args):
        raise DownloadError("Unsupported delimiter in job arguments")
    gcloud(
        args.project,
        "run",
        "jobs",
        "deploy",
        job,
        f"--region={args.region}",
        f"--source={DIRECTORY}",
        f"--service-account={args.service_account}",
        "--tasks=1",
        "--max-retries=0",
        "--task-timeout=24h",
        (
            f"--set-env-vars=LOOM_WORKSPACE_ID={args.workspace},"
            f"LOOM_STAGING_BUCKET={args.bucket},LOOM_SESSION_FILE={SECRET_MOUNT}"
        ),
        f"--set-secrets={SECRET_MOUNT}={secret}:1",
        f"--args=^{delimiter}^{delimiter.join(task_args)}",
        "--wait" if args.wait else "--execute-now",
    )
    report(
        status="completed" if args.wait else "started",
        job=job,
        workspace=args.workspace,
    )
    return 0


def main():
    parser = argparse.ArgumentParser(
        description="Launch a one-off Fresh Cap Loom download on Cloud Run"
    )
    add_download_args(parser)
    parser.add_argument("--project", default=os.environ.get("LOOM_GCP_PROJECT"))
    parser.add_argument("--region", default=os.environ.get("LOOM_GCP_REGION"))
    parser.add_argument(
        "--service-account", default=os.environ.get("LOOM_JOB_SERVICE_ACCOUNT")
    )
    parser.add_argument(
        "--wait", action="store_true", help="Wait for the Cloud Run job to finish"
    )
    args = parser.parse_args()
    if not args.dry_run and not (args.project and args.region and args.service_account):
        parser.error("real runs require --project, --region, and --service-account")
    try:
        return run(args) if args.dry_run else launch(args)
    except DownloadError as error:
        report(status="stopped", reason=str(error))
    except DefaultCredentialsError:
        report(
            status="stopped",
            reason="Run gcloud auth application-default login for local GCS access.",
        )
    except (
        GoogleAPIError,
        OSError,
        subprocess.CalledProcessError,
        ValueError,
    ) as error:
        report(status="stopped", reason=type(error).__name__)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
