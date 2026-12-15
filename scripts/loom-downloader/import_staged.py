import argparse
import hashlib
import json
import os
import time
from urllib.parse import unquote, urlsplit

import requests
from download import is_staged, positive_int, report, workspace_prefix
from google.api_core.exceptions import GoogleAPIError, NotFound, PreconditionFailed
from google.auth.exceptions import GoogleAuthError
from google.cloud import storage
from loom_api import DownloadError, Video
from restore import CAP_ID, FreshCap, load_manifest, restore, restore_plan

REPLAY_WINDOW = 23 * 60 * 60
NEEDED_SCOPES = {
    "profile:read",
    "organizations:read",
    "caps:read",
    "caps:upload",
    "caps:write",
    "library:read",
    "library:write",
}


def parse_gcs_target(target, raw_key, bucket):
    url = urlsplit(target["url"])
    expected = (
        url.hostname == "storage.googleapis.com"
        and unquote(url.path) == f"/{bucket}/{raw_key}"
    ) or (
        url.hostname == f"{bucket}.storage.googleapis.com"
        and unquote(url.path) == f"/{raw_key}"
    )
    if (
        target["type"] != "put"
        or url.scheme != "https"
        or not expected
        or url.username
        or url.password
        or url.port not in (None, 443)
    ):
        raise DownloadError(
            "Fresh Cap allocated an upload outside the configured GCS staging bucket"
        )


def read_state(blob):
    try:
        return json.loads(blob.download_as_text())
    except NotFound:
        return None


def write_state(blob, state):
    try:
        blob.upload_from_string(
            json.dumps(state), content_type="application/json", if_generation_match=0
        )
        return state
    except PreconditionFailed:
        existing = read_state(blob)
        if existing is None:
            raise DownloadError(
                "The import checkpoint disappeared during a retry"
            ) from None
        return existing


def same_media(blob, source):
    return (
        blob.size == source.size
        and bool(source.crc32c)
        and blob.crc32c == source.crc32c
    )


def copy_media(source, target):
    token = None
    try:
        while True:
            token, _, _ = target.rewrite(
                source,
                token=token,
                if_generation_match=0,
                if_source_generation_match=source.generation,
            )
            if token is None:
                break
    except PreconditionFailed:
        target.reload()
        if not same_media(target, source):
            raise DownloadError(
                "Fresh Cap upload path already holds different media"
            ) from None
    if not same_media(target, source):
        raise DownloadError("GCS did not confirm a matching copy")


def selected_plan(plan, mapped, limited):
    selected = []
    for space, folders, placements in plan:
        placements = {
            video: folder for video, folder in placements.items() if video in mapped
        }
        if limited:
            if not placements:
                continue
            ancestors = {folder for folder in placements.values() if folder is not None}
            for folder in reversed(folders):
                if folder["id"] in ancestors and folder["parent_id"] is not None:
                    ancestors.add(folder["parent_id"])
            folders = [folder for folder in folders if folder["id"] in ancestors]
        selected.append((space, folders, placements))
    return selected


def register_video(cap, bucket, prefix, source, owner, title):
    baseline = {"owner": owner, "checksum": source.crc32c, "size": source.size}
    reserved = write_state(
        bucket.blob(f"{prefix}/reserved.json"), {**baseline, "created": time.time()}
    )
    if any(reserved.get(name) != value for name, value in baseline.items()):
        raise DownloadError(
            "This video was already reserved for different media or a different Cap owner"
        )

    registration = bucket.blob(f"{prefix}/registered.json")
    record = read_state(registration)
    if record is None:
        if time.time() - reserved["created"] >= REPLAY_WINDOW:
            raise DownloadError(
                "An old upload reservation needs reconciliation before retrying"
            )
        allocated = cap.request(
            "POST",
            "/uploads",
            payload={
                "organizationId": cap.org,
                "fileName": "loom-import.mp4",
                "contentType": "video/mp4",
                "contentLength": source.size,
            },
            key=f"{prefix}/upload",
        )
        raw_key = allocated["rawFileKey"]
        parse_gcs_target(allocated["upload"], raw_key, bucket.name)
        record = {"cap_id": allocated["id"], "raw_key": raw_key}
        if write_state(registration, record) != record:
            raise DownloadError(
                "Fresh Cap returned a different recording for the same reservation"
            )

    cap_id = record["cap_id"]
    raw_key = record["raw_key"]
    if not CAP_ID.fullmatch(cap_id) or not raw_key.startswith(f"{owner}/{cap_id}/"):
        raise DownloadError(
            "The Cap upload checkpoint is outside this owner's recording path"
        )
    update = cap.request(
        "PATCH",
        f"/caps/{cap_id}",
        payload={"title": title, "public": False},
        key=f"{prefix}/title-private",
        confirmed=True,
    )
    if update.get("public") is not False:
        raise DownloadError("Fresh Cap did not confirm private sharing")
    copy_media(source, bucket.blob(raw_key))
    cap.request(
        "POST",
        f"/uploads/{cap_id}/complete",
        payload={"rawFileKey": raw_key, "contentLength": source.size},
        key=f"{prefix}/complete",
    )
    state = {"cap_id": cap_id, **baseline}
    if write_state(bucket.blob(f"{prefix}/accepted.json"), state) != state:
        raise DownloadError("The completed upload checkpoint conflicts")
    return cap_id


def wait_for_uploads(cap, pending):
    deadline = time.monotonic() + 15 * 60
    succeeded = True
    while pending:
        for cap_id, title in list(pending.items()):
            status = cap.request("GET", f"/caps/{cap_id}/status")["upload"]["status"]
            if status == "complete":
                report(status="playable", title=title)
                del pending[cap_id]
            elif status == "error":
                report(status="processing_failed", title=title)
                del pending[cap_id]
                succeeded = False
        if pending and time.monotonic() >= deadline:
            report(status="still_processing", titles=list(pending.values()))
            return False
        if pending:
            time.sleep(5)
    return succeeded


def run_import(args):
    workspace = args.workspace
    source_url = urlsplit(args.manifest)
    if source_url.scheme != "gs" or not source_url.hostname:
        raise DownloadError("Use the gs:// structure manifest from the staging run")
    manifest = load_manifest(args.manifest, workspace)
    restore_plan(manifest, {})
    bucket = storage.Client().bucket(source_url.hostname)
    prefix = workspace_prefix(workspace)
    staged = {
        blob.name: blob
        for blob in bucket.list_blobs(prefix=f"{prefix}/", delimiter="/")
        if blob.name.endswith(".mp4")
    }
    titles = {
        row["id"]: row.get("title") or "Untitled video" for row in manifest["videos"]
    }
    if not any(f"{prefix}/{identifier}.mp4" in staged for identifier in titles):
        raise DownloadError("No staged MP4 files match this manifest")
    token = os.environ.get("CAP_API_KEY") or os.environ.get("CAP_AGENT_TOKEN")
    cap = None
    owner = None
    ledger = None
    if token:
        cap = FreshCap(args.cap_url, args.cap_org, token)
        scopes = set(cap.request("GET", "/auth/status")["scopes"])
        missing = NEEDED_SCOPES - scopes
        if missing:
            raise DownloadError(
                "The Cap CLI key needs scopes: " + ", ".join(sorted(missing))
            )
        me = cap.request("GET", "/me")
        owner = me["id"]
        if cap.org is None:
            admins = [
                org
                for org in cap.request("GET", "/organizations")["organizations"]
                if org["role"] in ("admin", "owner")
            ]
            if len(admins) != 1:
                raise DownloadError(
                    "Multiple or no manageable Cap organizations. Specify --cap-org."
                )
            cap = FreshCap(args.cap_url, admins[0]["id"], token)
        org = cap.request("GET", cap.resources)["organization"]
        if org["role"] not in ("admin", "owner"):
            raise DownloadError(
                "The Cap CLI key must belong to a workspace admin or owner"
            )
        site = hashlib.sha256(cap.base.encode()).hexdigest()[:16]
        ledger = f"{prefix}/cap-import/{site}/{cap.org}"
        report(status="destination", workspace=org["name"], migration_owner=me["email"])
    elif not args.dry_run:
        raise DownloadError(
            "Set CAP_API_KEY to a Full Cap CLI access key before importing"
        )
    else:
        report(status="destination_unverified", reason="No Cap CLI access key is set")

    attempted = 0
    failed = 0
    mapped = {}
    pending = {}
    for entry in manifest["videos"]:
        video = Video(entry["id"], entry["owner"], titles[entry["id"]])
        source = staged.get(f"{prefix}/{video.id}.mp4")
        if source is None:
            continue
        checkpoint = f"{ledger}/{video.id}" if ledger else None
        try:
            complete = (
                read_state(bucket.blob(f"{checkpoint}/accepted.json"))
                if checkpoint
                else None
            )
            if complete:
                if complete.get("owner") != owner:
                    raise DownloadError(
                        "This video was imported under a different Cap owner"
                    )
                if (
                    not CAP_ID.fullmatch(complete.get("cap_id", ""))
                    or complete.get("checksum") != source.crc32c
                    or complete.get("size") != source.size
                ):
                    raise DownloadError(
                        "The completed registration does not match the staged file"
                    )
                mapped[video.id] = complete["cap_id"]
                pending[complete["cap_id"]] = video.title
                report(status="already_registered", title=video.title)
                continue
            if args.limit is not None and attempted >= args.limit:
                continue
            attempted += 1
            if not is_staged(source, workspace, video) or not source.crc32c:
                raise DownloadError("The staged recording could not be verified")
            if args.dry_run:
                report(
                    status="would_register",
                    title=video.title,
                    original_owner=video.owner,
                )
            else:
                cap_id = register_video(
                    cap, bucket, checkpoint, source, owner, video.title
                )
                mapped[video.id] = cap_id
                pending[cap_id] = video.title
                report(
                    status="registered", title=video.title, original_owner=video.owner
                )
        except (DownloadError, GoogleAPIError, requests.RequestException) as error:
            failed += 1
            reason = (
                str(error) if isinstance(error, DownloadError) else type(error).__name__
            )
            report(status="registration_failed", title=video.title, reason=reason)
    if mapped and not args.dry_run:
        restore(
            cap,
            workspace,
            selected_plan(
                restore_plan(manifest, mapped), mapped, args.limit is not None
            ),
            mapped,
            titles,
            False,
        )
    report(
        status="import_finished",
        attempted=attempted,
        registered=len(mapped),
        failed=failed,
        dry_run=args.dry_run,
    )
    if args.wait and pending and not args.dry_run:
        return int(not wait_for_uploads(cap, pending) or failed > 0)
    return int(failed > 0)


def main():
    parser = argparse.ArgumentParser(
        description="Register staged Loom MP4s and restore their placement in Fresh Cap"
    )
    parser.add_argument("--workspace", required=True, help="Source Loom workspace ID")
    parser.add_argument(
        "--manifest",
        required=True,
        help="gs:// structure manifest from the staging run",
    )
    parser.add_argument("--cap-url", required=True)
    parser.add_argument(
        "--cap-org",
        help="Destination Fresh Cap organization ID, inferred when there is exactly one",
    )
    parser.add_argument("--limit", type=positive_int)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--as-migration-owner",
        action="store_true",
        help="Import under the Cap API key owner",
    )
    parser.add_argument(
        "--wait",
        action="store_true",
        help="Wait for Fresh Cap to finish processing the recording",
    )
    args = parser.parse_args()
    if not args.dry_run and not args.as_migration_owner:
        parser.error(
            "real imports require --as-migration-owner to confirm ownership by the Cap API key account"
        )
    try:
        return run_import(args)
    except DownloadError as error:
        report(status="stopped", reason=str(error))
    except (
        GoogleAPIError,
        GoogleAuthError,
        OSError,
        requests.RequestException,
        ValueError,
        TypeError,
        KeyError,
    ) as error:
        report(status="stopped", reason=type(error).__name__)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
