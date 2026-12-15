import argparse
import os
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from queue import Empty, Queue
from threading import Event
from urllib.parse import urlsplit

import requests
from download import (
    DownloadCopyMissing,
    lookup_download_url,
    loom_session,
    positive_int,
    report,
    request_download_copy,
    stage_videos,
    workspace_prefix,
)
from google.api_core.exceptions import GoogleAPIError
from google.auth.exceptions import GoogleAuthError
from google.cloud import storage
from handoff import Handoff, hierarchy, manifest_rows, safe_reason
from handoff import run as run_handoff
from loom_api import DownloadError, RateLimited, SessionExpired, Video
from restore import load_manifest

PREPARE_INTERVAL_SECONDS = 1


def required_env(name):
    value = os.environ.get(name)
    if not value:
        raise DownloadError(f"Set {name} on the Cloud Run job")
    return value


def mounted_file(name):
    path = Path(required_env(name))
    if not path.is_file():
        raise DownloadError(f"{name} must point to a mounted secret file")
    return path


def scope_rows(rows, existing, limit):
    if limit is None:
        return rows
    return sorted(rows, key=lambda row: row["id"] not in existing)[:limit]


def staged_ids(bucket, prefix, rows):
    staged_keys = {
        blob.name for blob in bucket.list_blobs(prefix=f"{prefix}/", delimiter="/")
    }
    return {row["id"] for row in rows if f"{prefix}/{row['id']}.mp4" in staged_keys}


def prepare_scope(rows, existing, limit):
    return [row for row in rows if row["id"] not in existing][:limit]


def prepare_videos(loom, rows):
    counts = Counter()
    for index, row in enumerate(rows):
        if index:
            time.sleep(PREPARE_INTERVAL_SECONDS)
        title = row["title"] or "Untitled video"
        try:
            try:
                lookup_download_url(loom, row["id"])
                status = "mp4_already_ready"
            except DownloadCopyMissing:
                request_download_copy(loom, row["id"])
                status = "mp4_requested"
            report(status=status, title=title)
        except (RateLimited, SessionExpired) as error:
            status = (
                "loom_rate_limited"
                if isinstance(error, RateLimited)
                else "loom_session_expired"
            )
            counts[status] += 1
            report(status=status, title=title, reason=safe_reason(error))
            break
        except (DownloadError, requests.RequestException, ValueError) as error:
            status = "failed"
            report(status=status, title=title, reason=safe_reason(error))
        counts[status] += 1
    return counts


def run_prepare_only(workspace, rows, existing, limit):
    selected = prepare_scope(rows, existing, limit)
    report(
        status="pipeline_prepare_started",
        selected=len(selected),
        already_staged=len(existing),
    )
    counts = Counter()
    if selected:
        path = Path(
            os.environ.get("LOOM_SESSION_FILE")
            or Path.home() / ".config" / "fresh-cap" / "loom" / f"{workspace}.json"
        )
        if not path.is_file():
            raise DownloadError(
                "Set LOOM_SESSION_FILE to a saved Loom session JSON file"
            )
        with loom_session(path) as loom:
            counts = prepare_videos(loom, selected)
    unexamined = len(selected) - counts.total()
    success = len(selected) == counts["mp4_already_ready"] + counts["mp4_requested"]
    report(
        status="pipeline_prepare_finished",
        success=success,
        counts=counts,
        unexamined=unexamined,
    )
    return int(not success)


def pending_videos(work, stopped):
    while not stopped.is_set():
        try:
            video = work.get_nowait()
        except Empty:
            return
        if not stopped.is_set():
            yield video


def stage_batch(session, bucket, workspace, videos, *, dry_run, workers):
    if dry_run or workers == 1 or len(videos) <= 1:
        with loom_session(session) as loom, requests.Session() as media:
            _, counts = stage_videos(
                loom, media, bucket, workspace, videos, dry_run=dry_run
            )
            return counts

    work = Queue()
    for video in videos:
        work.put_nowait(video)
    stopped = Event()

    def stage_worker():
        try:
            with (
                closing(storage.Client()) as client,
                loom_session(session) as loom,
                requests.Session() as media,
            ):
                _, counts = stage_videos(
                    loom,
                    media,
                    client.bucket(bucket.name),
                    workspace,
                    pending_videos(work, stopped),
                )
                return counts
        except Exception:
            stopped.set()
            raise

    worker_count = min(workers, len(videos))
    with ThreadPoolExecutor(max_workers=worker_count) as executor:
        futures = [executor.submit(stage_worker) for _ in range(worker_count)]
        counts = Counter()
        for future in futures:
            counts.update(future.result())
        return counts


def run(args):
    workspace = required_env("LOOM_WORKSPACE_ID")
    prefix = workspace_prefix(workspace)
    manifest_url = required_env("LOOM_MANIFEST")
    bucket_name = required_env("LOOM_STAGING_BUCKET")
    location = urlsplit(manifest_url)
    if location.scheme != "gs" or location.netloc != bucket_name:
        raise DownloadError("LOOM_MANIFEST must be a gs:// URL in LOOM_STAGING_BUCKET")

    manifest = load_manifest(manifest_url, workspace)
    hierarchy(manifest)
    rows = manifest_rows(manifest)
    if not rows:
        raise DownloadError("The Loom manifest is empty")

    bucket = storage.Client().bucket(bucket_name)
    existing = staged_ids(bucket, prefix, rows)
    if args.prepare_only:
        return run_prepare_only(workspace, rows, existing, args.limit)

    cap_url = required_env("CAP_URL")
    cap_org = required_env("CAP_ORG_ID")
    secret = mounted_file("LOOM_HANDOFF_SECRET_FILE").read_text().strip()
    if not secret:
        raise DownloadError("The mounted handoff secret is empty")
    cap = Handoff(cap_url, cap_org, secret)
    destination = cap.request("preview-structure", placements=[])
    report(
        status="pipeline_destination_verified", workspace=destination["organization"]
    )

    apply = args.apply or args.import_only
    selected = scope_rows(rows, existing, args.limit)
    already_staged = [row for row in selected if row["id"] in existing]
    to_stage = [row for row in selected if row["id"] not in existing]

    report(
        status="pipeline_plan",
        dry_run=not apply,
        import_only=args.import_only,
        selected=len(selected),
        already_staged=len(already_staged),
        to_stage=len(to_stage),
        batch_size=args.batch_size,
        download_workers=0
        if args.import_only
        else args.download_workers
        if apply
        else 1,
        import_workers=min(args.import_workers, args.batch_size) if apply else 0,
    )
    staging_failed = False
    if to_stage and not args.import_only:
        staged_selection = to_stage if args.apply else to_stage[:1]
        videos = [
            Video(row["id"], row["owner"], row["title"]) for row in staged_selection
        ]
        session = mounted_file("LOOM_SESSION_FILE")
        counts = stage_batch(
            session,
            bucket,
            workspace,
            videos,
            dry_run=not args.apply,
            workers=args.download_workers,
        )
        staging_failed = bool(counts["failed"])
        report(status="pipeline_staging_finished", counts=counts)
        if args.apply:
            existing = staged_ids(bucket, prefix, selected)

    ids = {row["id"] for row in selected if row["id"] in existing}
    missing = len(selected) - len(ids)
    if args.import_only and not ids:
        raise DownloadError("No staged MP4 files match the selected manifest")
    result = 0
    if ids:
        handoff_args = argparse.Namespace(
            workspace=workspace,
            manifest=manifest_url,
            cap_url=cap_url,
            cap_org=cap_org,
            limit=args.limit,
            apply=apply,
            wait=apply,
        )
        result = run_handoff(
            handoff_args,
            manifest=manifest,
            secret=secret,
            selection_ids=ids,
            batch_size=args.batch_size if apply else None,
            import_workers=args.import_workers if apply else 1,
            wait_timeout=args.batch_timeout_minutes * 60,
        )

    if apply:
        failed = bool(result or staging_failed or (missing and not args.import_only))
        report(
            status="pipeline_finished",
            success=not failed,
            missing_staging=missing,
            import_only=args.import_only,
        )
        return int(failed)

    report(status="pipeline_preview_finished", cap_preflight_remaining=missing)
    return int(bool(result or staging_failed))


def main():
    parser = argparse.ArgumentParser(
        description="Run an unattended Loom migration into Fresh Cap"
    )
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    mode.add_argument(
        "--import-only",
        action="store_true",
        help="Import staged GCS recordings without contacting Loom",
    )
    mode.add_argument(
        "--prepare-only",
        action="store_true",
        help="Request missing Loom MP4s without waiting for generation or transferring media",
    )
    parser.add_argument(
        "--limit",
        type=positive_int,
        help="Limit selected recordings. Prepare-only skips staged files before applying this limit.",
    )
    parser.add_argument(
        "--batch-size",
        type=positive_int,
        default=3,
        help="Maximum recordings submitted before waiting",
    )
    parser.add_argument(
        "--download-workers",
        type=positive_int,
        default=1,
        help="Concurrent Loom-to-GCS downloads during --apply (default: 1)",
    )
    parser.add_argument(
        "--import-workers",
        type=positive_int,
        default=1,
        help="Concurrent Cap submissions, capped by --batch-size (default: 1)",
    )
    parser.add_argument("--batch-timeout-minutes", type=positive_int, default=120)
    try:
        return run(parser.parse_args())
    except (
        DownloadError,
        GoogleAPIError,
        GoogleAuthError,
        OSError,
        requests.RequestException,
        ValueError,
        TypeError,
        KeyError,
    ) as error:
        report(status="pipeline_stopped", reason=safe_reason(error))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
