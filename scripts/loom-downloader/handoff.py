import argparse
import os
import re
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from itertools import islice
from urllib.parse import urlsplit

import requests
from download import is_staged, positive_int, report, workspace_prefix
from google.api_core.exceptions import GoogleAPIError
from google.auth.exceptions import GoogleAuthError
from google.cloud import storage
from import_staged import copy_media
from loom_api import DownloadError, Video, retry_after_seconds
from restore import CAP_ID, FreshCap, load_manifest, restore_plan

LOOM_ID = re.compile(r"[a-f0-9]{32}")
CHECKSUM = re.compile(r"[A-Za-z0-9+/]{6}==")
MAX_BYTES = 10 * 1024**3
PROCESSING_PHASES = ("processing", "generating_thumbnail")
PENDING_RESULTS = (*PROCESSING_PHASES, "started", "already-processing")
CAP_RETRY_DELAYS = (2, 4, 8, 16, 32)


class RetryableHandoffError(DownloadError):
    def __init__(self, message, retry_after=None):
        super().__init__(message)
        self.retry_after = retry_after


class Handoff:
    def __init__(self, base, org, secret):
        validated = FreshCap(base, org, secret)
        self.url = (
            validated.base.removesuffix("/api/v1") + "/api/internal/loom-imports/staged"
        )
        self.org = validated.org
        self.secret = secret

    def request(self, action, **data):
        delays = iter(CAP_RETRY_DELAYS if action != "status" else ())
        while True:
            try:
                return self.request_once(action, data)
            except (
                RetryableHandoffError,
                requests.ConnectionError,
                requests.Timeout,
            ) as error:
                delay = next(delays, None)
                if delay is None:
                    raise
                if (
                    isinstance(error, RetryableHandoffError)
                    and error.retry_after is not None
                ):
                    delay = error.retry_after
                    if delay > 60:
                        raise
                report(
                    status="cap_request_retry",
                    action=action,
                    title=data.get("title"),
                    reason=safe_reason(error),
                    retry_in_seconds=delay,
                )
                if delay:
                    time.sleep(delay)

    def request_once(self, action, data):
        with requests.post(
            self.url,
            headers={"X-Loom-Staged-Import-Secret": self.secret},
            json={"action": action, "org": self.org, **data},
            timeout=(10, 90),
            allow_redirects=False,
        ) as response:
            if not response.ok or response.is_redirect:
                message = f"Fresh Cap rejected {action} (HTTP {response.status_code})"
                if response.status_code in (408, 429) or response.status_code >= 500:
                    raise RetryableHandoffError(
                        message,
                        retry_after_seconds(response.headers.get("Retry-After")),
                    )
                raise DownloadError(message)
            result = response.json()
        if result["status"] == "blocked":
            raise DownloadError(result["message"])
        return result


def hierarchy(manifest):
    all_paths = []
    video_paths = defaultdict(list)
    for space, folders, placements in restore_plan(manifest, {}):
        root = {"space": space["name"].strip(), "folders": []}
        all_paths.append(root)
        paths = {None: root}
        for folder in folders:
            path = {
                "space": root["space"],
                "folders": [
                    *paths[folder["parent_id"]]["folders"],
                    folder["name"].strip(),
                ],
            }
            if len(path["folders"]) > 32:
                raise DownloadError(f"Folder depth exceeds 32 in {root['space']}")
            paths[folder["id"]] = path
            all_paths.append(path)
        for video, folder in placements.items():
            video_paths[video].append(paths[folder])
    return all_paths, video_paths


def upload_key(allocation):
    key = allocation["rawKey"]
    video_id = allocation["videoId"]
    owner_id, separator, suffix = key.partition("/")
    if (
        not separator
        or not CAP_ID.fullmatch(owner_id)
        or not CAP_ID.fullmatch(video_id)
        or suffix != f"{video_id}/raw-upload.mp4"
    ):
        raise DownloadError("Fresh Cap allocated an unexpected recording path")
    return key


def run_video(api, source, payload, dry_run):
    if api is None:
        return "owner-unverified"
    if dry_run:
        return api.request("preview", **payload)["status"]
    allocated = api.request("prepare", **payload)
    if allocated["status"] == "copy":
        copy_media(source, source.bucket.blob(upload_key(allocated)))
    elif allocated["status"] not in (*PROCESSING_PHASES, "complete"):
        raise DownloadError("Fresh Cap returned an unexpected upload state")
    return api.request("complete", **payload)["status"]


def wait_for_processing(api, pending, timeout, poll_seconds):
    deadline = time.monotonic() + timeout
    complete = 0
    failed = 0
    while pending:
        for payload in pending[:]:
            title = payload["title"]
            try:
                phase = api.request("status", **payload)["status"]
                if phase == "complete":
                    pending.remove(payload)
                    complete += 1
                    report(status="playable", title=title)
                elif phase not in PROCESSING_PHASES:
                    raise DownloadError(f"Fresh Cap reported {phase}")
            except (RetryableHandoffError, requests.RequestException) as error:
                report(status="status_retry", title=title, reason=safe_reason(error))
            except DownloadError as error:
                failed += 1
                pending.remove(payload)
                report(
                    status="processing_failed", title=title, reason=safe_reason(error)
                )
        if pending and time.monotonic() >= deadline:
            report(status="still_processing", titles=[row["title"] for row in pending])
            break
        if pending:
            time.sleep(poll_seconds)
    return complete, failed


def manifest_rows(manifest):
    rows = manifest["videos"]
    source_ids = set()
    for entry in rows:
        identifier = entry["id"]
        if not LOOM_ID.fullmatch(identifier) or identifier in source_ids:
            raise DownloadError(
                "The manifest contains an invalid or repeated Loom video ID"
            )
        source_ids.add(identifier)
    return rows


def safe_reason(error):
    return str(error) if isinstance(error, DownloadError) else type(error).__name__


def import_staged_video(entry, api, bucket, workspace, prefix, video_paths, *, dry_run):
    title = (entry["title"] or "").strip()
    owner = (entry["owner"] or "").strip()
    video = Video(entry["id"], owner, title)
    source = bucket.blob(f"{prefix}/{video.id}.mp4")
    try:
        if not title or len(title) > 255 or not owner or len(owner) > 255:
            raise DownloadError(
                "Loom owner or title is missing or exceeds Fresh Cap's field limits"
            )
        if not is_staged(source, workspace, video):
            raise DownloadError("Staged video is missing")
        if (
            not source.crc32c
            or not CHECKSUM.fullmatch(source.crc32c)
            or not 1 <= source.size <= MAX_BYTES
        ):
            raise DownloadError("Staged media has no valid checksum or exceeds 10 GB")
        placements = video_paths[video.id]
        payload = {
            "loomWorkspace": workspace,
            "loomVideo": video.id,
            "email": owner,
            "title": title,
            "bucket": bucket.name,
            "size": source.size,
            "checksum": source.crc32c,
            "placements": placements,
        }
        status = run_video(api, source, payload, dry_run)
        report(
            status=status,
            title=title,
            original_owner=owner,
            paths=[[path["space"], *path["folders"]] for path in placements],
        )
        return status, payload, False
    except (DownloadError, GoogleAPIError, requests.RequestException) as error:
        report(
            status="handoff_failed",
            title=title,
            original_owner=owner,
            reason=safe_reason(error),
        )
        uncertain = isinstance(
            error, (RetryableHandoffError, GoogleAPIError, requests.RequestException)
        )
        return "failed", None, uncertain


def import_group(entries, workers, batch_size, pending):
    return list(islice(entries, min(workers, batch_size - len(pending))))


def run(
    args,
    *,
    manifest=None,
    secret=None,
    batch_size=None,
    import_workers=1,
    wait_timeout=900,
    selection_ids=None,
):
    workspace = args.workspace
    prefix = workspace_prefix(workspace)
    location = urlsplit(args.manifest)
    if location.scheme != "gs" or not location.hostname:
        raise DownloadError("Use the gs:// structure manifest from Loom staging")
    if manifest is None:
        manifest = load_manifest(args.manifest, workspace)
    all_paths, video_paths = hierarchy(manifest)
    rows = manifest_rows(manifest)
    if selection_ids is not None:
        rows = [row for row in rows if row["id"] in selection_ids]
    whole_manifest = len(rows) == len(manifest["videos"])

    bucket = storage.Client().bucket(location.hostname)
    staged_names = {
        blob.name for blob in bucket.list_blobs(prefix=f"{prefix}/", delimiter="/")
    }
    secret = secret or os.environ.get("LOOM_STAGED_IMPORT_SECRET")
    if secret and not args.cap_org:
        raise DownloadError(
            "Pass --cap-org to check each original owner's workspace membership"
        )
    if args.apply and not secret:
        raise DownloadError("Set LOOM_STAGED_IMPORT_SECRET to apply the handoff")
    api = Handoff(args.cap_url, args.cap_org, secret) if secret else None
    if not api:
        report(
            status="destination_unverified",
            reason="No handoff secret is set. Only staged media and Loom metadata will be checked.",
        )
    available = [row for row in rows if f"{prefix}/{row['id']}.mp4" in staged_names]
    if not available:
        raise DownloadError("No staged MP4 files match the manifest")
    missing = len(rows) - len(available)
    selection = available[: args.limit]
    attempted = 0
    failed = 0
    complete = 0
    pending = []
    interrupted = False
    poll_seconds = 15 if batch_size is not None else 5
    if batch_size is not None and args.apply and missing:
        raise DownloadError(f"{missing} manifest recordings are still missing from GCS")
    if api:
        first = api.request("preview-structure", placements=[])
        report(status="destination_verified", workspace=first["organization"])

    def submit(entry):
        return import_staged_video(
            entry, api, bucket, workspace, prefix, video_paths, dry_run=not args.apply
        )

    batch_limit = batch_size if batch_size is not None else 1
    workers = min(import_workers, batch_limit)
    entries = iter(selection)
    with ExitStack() as stack:
        dispatch = map
        if workers > 1:
            dispatch = stack.enter_context(ThreadPoolExecutor(max_workers=workers)).map
        while group := import_group(
            entries, workers, batch_limit, pending if batch_size is not None else []
        ):
            for status, payload, uncertain in dispatch(submit, group):
                attempted += 1
                if status in PENDING_RESULTS:
                    pending.append(payload)
                elif status in ("complete", "already-complete"):
                    complete += 1
                elif status == "failed":
                    failed += 1
                    if batch_size is not None and args.apply and uncertain:
                        interrupted = True

            if interrupted:
                break
            if args.wait and batch_size is not None and len(pending) >= batch_size:
                batch_complete, batch_failed = wait_for_processing(
                    api, pending, wait_timeout, poll_seconds
                )
                complete += batch_complete
                failed += batch_failed
                if pending:
                    interrupted = True
                    break

    if args.wait and pending and not interrupted:
        batch_complete, batch_failed = wait_for_processing(
            api, pending, wait_timeout, poll_seconds
        )
        complete += batch_complete
        failed += batch_failed

    if (
        api
        and whole_manifest
        and args.limit is None
        and not missing
        and not failed
        and (not args.wait or not pending)
    ):
        action = "apply-structure" if args.apply else "preview-structure"
        for start in range(0, len(all_paths), 100):
            api.request(action, placements=all_paths[start : start + 100])
        report(
            status="structure-restored" if args.apply else "structure-checked",
            paths=len(all_paths),
        )

    report(
        status="handoff_finished",
        attempted=attempted,
        failed=failed,
        complete=complete,
        still_processing=len(pending) if args.wait else 0,
        missing_staging=missing,
        unexamined_staged=len(available) - attempted,
        dry_run=not args.apply,
    )
    return int(
        failed > 0
        or (args.wait and bool(pending))
        or (args.limit is None and missing > 0)
    )


def main():
    parser = argparse.ArgumentParser(
        description="Hand off staged Loom recordings under their original Fresh Cap owners"
    )
    parser.add_argument("--workspace", required=True, help="Source Loom workspace ID")
    parser.add_argument(
        "--manifest",
        required=True,
        help="gs:// structure manifest from the staging run",
    )
    parser.add_argument(
        "--cap-url", required=True, help="Destination Fresh Cap HTTPS origin"
    )
    parser.add_argument("--cap-org", help="Destination Fresh Cap workspace ID")
    parser.add_argument(
        "--limit",
        type=positive_int,
        help="Inspect at most N staged videos in manifest order",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Preview only (default)")
    mode.add_argument(
        "--apply",
        action="store_true",
        help="Copy, register and place each staged video",
    )
    parser.add_argument(
        "--wait", action="store_true", help="Wait for playback readiness after applying"
    )
    args = parser.parse_args()
    if args.wait and not args.apply:
        parser.error("--wait requires --apply")
    if args.apply and not args.cap_org:
        parser.error("--apply requires --cap-org")
    try:
        return run(args)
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
        report(status="stopped", reason=safe_reason(error))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
