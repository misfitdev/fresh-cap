import argparse
import base64
import csv
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from collections import Counter
from dataclasses import asdict
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import requests
from discover import discover_videos
from google.api_core.exceptions import GoogleAPIError, NotFound, PreconditionFailed
from google.auth.exceptions import GoogleAuthError
from google.cloud import storage
from loom_api import (
    LOOM,
    VIDEO_ID,
    DownloadError,
    RateLimited,
    SessionExpired,
    Video,
    graphql,
    retry_after_seconds,
)

CHUNK_SIZE = 8 * 1024 * 1024
DEFAULT_DOWNLOAD_COPY_TIMEOUT = 1200
DOWNLOAD_COPY_POLL_SECONDS = 5
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,128}")
DOWNLOAD_QUERY = """
query GetVideoTranscodedUrl($videoId: ID!, $forceOriginal: Boolean) {
  getVideoTranscodedUrl(videoId: $videoId, forceOriginal: $forceOriginal) {
    __typename
    ... on VideoSource { url }
  }
}
"""


REGENERATE_QUERY = """
mutation RegenerateMP4($input: RegenerateMP4Input!) {
  regenerateMP4(input: $input) {
    __typename
    ... on RegenerateMP4Payload { success }
  }
}
"""


class DownloadCopyMissing(DownloadError):
    pass


def loom_domain(host):
    return host == "loom.com" or host.endswith(".loom.com")


def video_id(value):
    if VIDEO_ID.fullmatch(value):
        return value
    url = urlsplit(value)
    match = re.fullmatch(r"/(?:share|embed)/([A-Za-z0-9_-]{10,64})/?", url.path)
    if url.scheme == "https" and loom_domain(url.hostname or "") and match:
        return match[1]
    raise DownloadError("Invalid Loom video ID or share URL")


def read_inventory(data, workspace_id, id_column, owner_column, title_column):
    reader = csv.DictReader(io.StringIO(data.removeprefix("\ufeff"), newline=""))
    headers = {name.strip().casefold(): name for name in reader.fieldnames or []}
    source = headers.get(id_column.casefold())
    if not source:
        raise DownloadError(f"Inventory has no {id_column!r} column")
    workspace = headers.get("workspace id")
    owner = headers.get(owner_column.casefold())
    title = headers.get(title_column.casefold())
    videos = {}
    for number, row in enumerate(reader, 2):
        assigned_workspace = (row.get(workspace) or "").strip()
        if assigned_workspace and assigned_workspace != workspace_id:
            raise DownloadError(f"Row {number} belongs to another Loom workspace")
        try:
            identifier = video_id((row.get(source) or "").strip())
        except DownloadError as error:
            raise DownloadError(f"Row {number}: {error}") from None
        entry = Video(
            identifier,
            (row.get(owner) or "").strip().lower(),
            (row.get(title) or "").strip(),
        )
        existing = videos.get(identifier)
        if (
            existing
            and existing.owner
            and entry.owner
            and existing.owner != entry.owner
        ):
            raise DownloadError(f"Conflicting owners for Loom video {identifier}")
        if existing:
            entry = Video(
                identifier, existing.owner or entry.owner, existing.title or entry.title
            )
        videos[identifier] = entry
    if not videos:
        raise DownloadError("Inventory contains no videos")
    return videos.values()


def read_session_cookies(path):
    state = json.loads(path.read_text())
    fields = ("name", "value", "domain", "path", "expires")
    return [
        {name: cookie[name] for name in fields if name in cookie}
        for cookie in state.get("cookies", [])
        if cookie["domain"].lstrip(".") in ("loom.com", "www.loom.com")
    ]


def loom_session(path):
    session = requests.Session()
    for cookie in read_session_cookies(path):
        expires = cookie.get("expires", -1)
        session.cookies.set(
            cookie["name"],
            cookie["value"],
            domain=cookie["domain"],
            path=cookie["path"],
            secure=True,
            expires=int(expires) if expires > 0 else None,
        )
    if not any(
        cookie.name == "connect.sid" and not cookie.is_expired()
        for cookie in session.cookies
    ):
        session.close()
        raise SessionExpired("No active Loom session found. Sign into Loom again.")
    return session


def download_source_url(source):
    if isinstance(source, dict):
        kind = source.get("__typename")
        url = source.get("url")
        if kind == "VideoSource" and isinstance(url, str) and url:
            return url
        if kind == "EntityNotFoundError":
            raise DownloadCopyMissing("Loom has no downloadable MP4 for this video yet")
        if kind == "UserNotAuthorizedError":
            raise DownloadError("Loom denied downloads for this account and recording")
    raise DownloadError("Loom did not provide a downloadable video for this account")


def lookup_download_url(session, identifier):
    data = graphql(
        session,
        "GetVideoTranscodedUrl",
        DOWNLOAD_QUERY,
        {"videoId": identifier, "forceOriginal": False},
        ("video", identifier),
    )
    return download_source_url(data.get("getVideoTranscodedUrl"))


def download_copy_timeout():
    configured = os.environ.get(
        "DOWNLOAD_COPY_TIMEOUT", str(DEFAULT_DOWNLOAD_COPY_TIMEOUT)
    )
    try:
        return positive_int(configured)
    except (ValueError, argparse.ArgumentTypeError):
        raise DownloadError(
            "DOWNLOAD_COPY_TIMEOUT must be a positive integer in seconds"
        ) from None


def request_download_copy(session, identifier):
    data = graphql(
        session,
        "RegenerateMP4",
        REGENERATE_QUERY,
        {"input": {"videoId": identifier, "regenerationType": "DOWNLOAD"}},
        ("video", identifier),
    )
    result = data.get("regenerateMP4")
    if (
        not isinstance(result, dict)
        or result.get("__typename") != "RegenerateMP4Payload"
        or result.get("success") is not True
    ):
        raise DownloadError("Loom declined to prepare a downloadable MP4")


def download_url(session, identifier, *, regenerate=False):
    timeout = download_copy_timeout()
    try:
        return lookup_download_url(session, identifier)
    except DownloadCopyMissing:
        if not regenerate:
            raise

    request_download_copy(session, identifier)

    deadline = time.monotonic() + timeout
    while True:
        try:
            return lookup_download_url(session, identifier)
        except DownloadCopyMissing:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise DownloadError(
                    f"Loom did not finish preparing the MP4 within {timeout} seconds"
                ) from None
            time.sleep(min(DOWNLOAD_COPY_POLL_SECONDS, remaining))


def verify_media_url(url):
    parsed = urlsplit(url)
    host = parsed.hostname or ""
    if (
        parsed.scheme != "https"
        or parsed.username is not None
        or parsed.password is not None
        or parsed.port not in (None, 443)
        or not (
            loom_domain(host)
            or host.endswith((".cloudfront.net", ".amazonaws.com"))
            or host == "storage.googleapis.com"
        )
    ):
        raise DownloadError("Loom returned an unexpected media host")
    if parsed.path.lower().endswith((".m3u8", ".mpd", ".webm")):
        raise DownloadError("Loom did not provide a direct MP4 download")


def request_media(session, url):
    delays = iter((2, 4, 8))
    while True:
        response = session.get(
            url, stream=True, timeout=(10, 90), allow_redirects=False
        )
        if response.status_code not in (500, 502, 503, 504):
            return response
        fallback = next(delays, None)
        if fallback is None:
            return response
        retry_after = retry_after_seconds(response.headers.get("Retry-After"))
        delay = fallback if retry_after is None else retry_after
        if delay > 60:
            return response
        response.close()
        report(
            status="media_request_retry",
            http_status=response.status_code,
            retry_in_seconds=delay,
        )
        if delay:
            time.sleep(delay)


def open_media(session, url):
    for _ in range(4):
        verify_media_url(url)
        response = request_media(session, url)
        if not response.is_redirect:
            if response.status_code == 200:
                return response
            response.close()
            if response.status_code == 429:
                raise RateLimited(
                    "The media host limited downloads. Restart after the limit clears."
                )
            raise DownloadError(f"Media host returned HTTP {response.status_code}")
        with response:
            url = urljoin(url, response.headers["Location"])
    raise DownloadError("Too many redirects from Loom's media host")


def is_staged(blob, workspace_id, video):
    try:
        blob.reload()
    except NotFound:
        return False
    metadata = blob.metadata or {}
    if (
        metadata.get("loom-workspace-id") == workspace_id
        and metadata.get("loom-video-id") == video.id
        and blob.content_type == "video/mp4"
        and (blob.size or 0) > 0
    ):
        return True
    raise DownloadError("Staging key is occupied by a different or incomplete object")


def stage_video(media, url, blob, workspace_id, video):
    with open_media(media, url) as response:
        chunks = response.iter_content(chunk_size=CHUNK_SIZE)
        first = next(chunks, b"")
        if first[4:8] != b"ftyp":
            raise DownloadError("Loom did not return an MP4 file")
        blob.metadata = {
            "loom-workspace-id": workspace_id,
            "loom-video-id": video.id,
            "loom-owner-email": video.owner,
            "loom-title-base64": base64.b64encode(video.title.encode()).decode("ascii"),
        }
        try:
            with blob.open(
                "wb",
                chunk_size=CHUNK_SIZE,
                content_type="video/mp4",
                if_generation_match=0,
            ) as output:
                written = output.write(first)
                for chunk in chunks:
                    written += output.write(chunk)
                length = response.headers.get("Content-Length")
                if length and written != int(length):
                    raise DownloadError("Media download ended before all bytes arrived")
        except PreconditionFailed:
            if is_staged(blob, workspace_id, video):
                return "already_staged"
            raise
    return "staged"


def report(**fields):
    print(json.dumps(fields, ensure_ascii=False), flush=True)


def load_videos(args, bucket, prefix):
    if args.video:
        return [
            Video(identifier, "", "")
            for identifier in dict.fromkeys(map(video_id, args.video))
        ]
    if args.csv:
        data = args.csv.read_text(encoding="utf-8-sig")
    else:
        inventory = args.inventory or os.environ.get("LOOM_INVENTORY", "inventory.csv")
        if not re.fullmatch(r"[A-Za-z0-9_-]+\.csv", inventory):
            raise DownloadError(
                "Inventory must be a CSV filename in the workspace prefix"
            )
        data = bucket.blob(f"{prefix}/{inventory}").download_as_text(
            encoding="utf-8-sig"
        )
    return read_inventory(
        data,
        args.workspace,
        args.id_column,
        args.owner_column,
        args.title_column,
    )


def prepare_session(args):
    session_file = (
        args.session_file
        or Path.home() / ".config" / "fresh-cap" / "loom" / f"{args.workspace}.json"
    )
    first_local_run = (
        args.session_file is None and not session_file.is_file() and sys.stdin.isatty()
    )
    if args.brave_session:
        session_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        save_brave_session(session_file)
    elif args.login or first_local_run:
        subprocess.run(
            [sys.executable, "-m", "playwright", "install", "chromium"], check=True
        )
        session_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        save_session(session_file, replace=True)
    if not session_file.is_file():
        raise SessionExpired(
            "No Loom session. Use --brave-session, --login, or --session-file."
        )
    with loom_session(session_file):
        pass
    return session_file


def workspace_prefix(workspace):
    if not IDENTIFIER.fullmatch(workspace):
        raise DownloadError("Invalid Loom workspace ID")
    return f"loom-staging/{workspace}"


def save_structure(bucket, prefix, workspace, spaces, videos, incomplete):
    manifest = json.dumps(
        {
            "version": 1,
            "workspace": workspace,
            "incomplete_spaces": incomplete,
            "spaces": spaces,
            "videos": [
                asdict(video) for video in sorted(videos, key=lambda video: video.id)
            ],
        },
        sort_keys=True,
    )
    fingerprint = hashlib.sha256(manifest.encode()).hexdigest()[:24]
    key = f"{prefix}/structure-{fingerprint}.json"
    try:
        bucket.blob(key).upload_from_string(
            manifest, content_type="application/json", if_generation_match=0
        )
    except PreconditionFailed:
        if bucket.blob(key).download_as_text() != manifest:
            raise DownloadError(
                "GCS already contains a different structure manifest"
            ) from None
    report(status="structure_saved", manifest=f"gs://{bucket.name}/{key}")


def stage_videos(loom, media, bucket, workspace, videos, *, dry_run=False, limit=None):
    counts = Counter()
    attempted = 0
    prefix = workspace_prefix(workspace)
    for video in videos:
        if limit is not None and attempted >= limit:
            break
        title = video.title or "Untitled video"
        try:
            blob = bucket.blob(f"{prefix}/{video.id}.mp4")
            if is_staged(blob, workspace, video):
                status = "already_staged"
            else:
                attempted += 1
                url = download_url(loom, video.id, regenerate=not dry_run)
                if dry_run:
                    verify_media_url(url)
                    status = "would_stage"
                else:
                    status = stage_video(media, url, blob, workspace, video)
            report(title=title, status=status)
        except (SessionExpired, RateLimited):
            raise
        except DownloadCopyMissing as error:
            status = "would_request_mp4"
            report(title=title, status=status, reason=str(error))
        except DownloadError as error:
            status = "failed"
            report(title=title, status=status, reason=str(error))
        except (GoogleAPIError, requests.RequestException, ValueError) as error:
            status = "failed"
            report(title=title, status=status, reason=type(error).__name__)
        counts[status] += 1
    return attempted, counts


def run(args):
    prefix = workspace_prefix(args.workspace)
    bucket = storage.Client().bucket(args.bucket)
    videos = (
        None
        if args.discover_spaces or args.space
        else load_videos(args, bucket, prefix)
    )
    session_file = prepare_session(args)
    incomplete = 0
    with loom_session(session_file) as loom, requests.Session() as media:
        if videos is None:
            videos, spaces, incomplete = discover_videos(
                loom, args.workspace, args.space, report
            )
            if not args.dry_run:
                save_structure(
                    bucket, prefix, args.workspace, spaces, videos, incomplete
                )
        attempted, counts = stage_videos(
            loom,
            media,
            bucket,
            args.workspace,
            videos,
            dry_run=args.dry_run,
            limit=args.limit,
        )
    report(
        status="finished",
        dry_run=args.dry_run,
        attempted=attempted,
        incomplete_spaces=incomplete,
        unexamined=len(videos) - counts.total(),
        counts=counts,
    )
    return int(counts["failed"] > 0 or incomplete > 0)


def write_session(path, cookies, *, replace):
    cookies = [
        cookie
        for cookie in cookies
        if cookie["domain"].lstrip(".") in ("loom.com", "www.loom.com")
    ]
    if not any(cookie["name"] == "connect.sid" for cookie in cookies):
        raise SessionExpired(
            "This browser profile has no Loom session. Sign into Loom in that profile first."
        )
    if replace:
        with tempfile.NamedTemporaryFile(
            mode="w", dir=path.parent, delete=False
        ) as file:
            pending = Path(file.name)
            try:
                json.dump({"cookies": cookies}, file)
                file.close()
                pending.replace(path)
            finally:
                pending.unlink(missing_ok=True)
    else:
        with os.fdopen(
            os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w"
        ) as file:
            json.dump({"cookies": cookies}, file)


def brave_endpoint(port_file):
    try:
        port, endpoint = port_file.read_text().splitlines()[:2]
        if 1 <= int(port) <= 65535 and re.fullmatch(
            r"/devtools/browser(?:/[A-Za-z0-9-]+)?", endpoint
        ):
            return f"ws://127.0.0.1:{port}{endpoint}"
    except (OSError, ValueError):
        pass
    raise DownloadError(
        "In Brave, enable remote debugging at brave://inspect/#remote-debugging."
    )


def save_brave_session(path):
    from playwright.sync_api import Error as PlaywrightError
    from playwright.sync_api import sync_playwright

    port_file = (
        Path.home()
        / "Library/Application Support/BraveSoftware/Brave-Browser/DevToolsActivePort"
    )
    endpoint = brave_endpoint(port_file)
    print(
        "Allow the debugging connection in Brave if it prompts you.",
        file=sys.stderr,
        flush=True,
    )
    with sync_playwright() as playwright:
        try:
            browser = playwright.chromium.connect_over_cdp(
                endpoint, timeout=60_000, is_local=True, no_defaults=True
            )
            sessions = []
            for context in browser.contexts:
                if not any(
                    urlsplit(page.url).hostname in ("loom.com", "www.loom.com")
                    for page in context.pages
                ):
                    continue
                cookies = context.cookies([LOOM])
                if any(cookie["name"] == "connect.sid" for cookie in cookies):
                    sessions.append(cookies)
        except PlaywrightError:
            raise DownloadError(
                "Could not connect to Brave. Enable debugging at brave://inspect/#remote-debugging and allow the connection."
            ) from None
    if len(sessions) != 1:
        raise SessionExpired(
            "Open Loom in exactly one signed-in Brave profile, then retry."
        )
    write_session(path, sessions[0], replace=True)


def save_session(path, *, replace=False):
    from playwright.sync_api import sync_playwright

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=False)
        try:
            context = browser.new_context()
            page = context.new_page()
            page.goto(f"{LOOM}/login", wait_until="domcontentloaded")
            input("Sign in to Loom, then press Enter here. ")
            write_session(path, context.cookies([LOOM]), replace=replace)
        finally:
            browser.close()


def positive_int(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return number


def add_download_args(job):
    job.add_argument(
        "--workspace",
        default=os.environ.get("LOOM_WORKSPACE_ID"),
        required=not os.environ.get("LOOM_WORKSPACE_ID"),
    )
    job.add_argument(
        "--bucket",
        default=os.environ.get("LOOM_STAGING_BUCKET"),
        required=not os.environ.get("LOOM_STAGING_BUCKET"),
    )
    job.add_argument(
        "--session-file",
        type=Path,
        default=os.environ.get("LOOM_SESSION_FILE"),
    )
    source = job.add_mutually_exclusive_group()
    source.add_argument("--inventory", help="CSV filename in the workspace GCS prefix")
    source.add_argument("--csv", type=Path, help="Local CSV inventory")
    source.add_argument(
        "--discover-spaces",
        action="store_true",
        help="Discover open spaces in the selected workspace",
    )
    source.add_argument(
        "--space",
        action="append",
        help="A Loom space ID or URL. Repeat to walk a specific set of spaces.",
    )
    source.add_argument(
        "--video",
        action="append",
        help="An explicit Loom video ID or share URL. Repeat for more videos.",
    )
    job.add_argument(
        "--dry-run",
        action="store_true",
        help="Check Loom and GCS without downloading or staging media",
    )
    job.add_argument(
        "--limit",
        type=positive_int,
        help="Maximum number of unstaged videos to attempt",
    )
    login = job.add_mutually_exclusive_group()
    login.add_argument(
        "--login",
        action="store_true",
        help="Sign in to Loom interactively before running",
    )
    login.add_argument(
        "--brave-session",
        action="store_true",
        help="Use the signed-in Loom tab in an existing Brave browser on macOS",
    )
    job.add_argument("--id-column", default="Video ID")
    job.add_argument("--owner-column", default="Creator Email")
    job.add_argument("--title-column", default="Video Title")


def main():
    parser = argparse.ArgumentParser(
        description="Stage authenticated Loom downloads in GCS"
    )
    subcommands = parser.add_subparsers(dest="command", required=True)
    auth = subcommands.add_parser("auth")
    auth.add_argument("session_file", type=Path)
    add_download_args(subcommands.add_parser("download"))
    args = parser.parse_args()
    try:
        if args.command == "auth":
            save_session(args.session_file)
            return 0
        return run(args)
    except DownloadError as error:
        report(status="stopped", reason=str(error))
    except (
        GoogleAPIError,
        GoogleAuthError,
        OSError,
        requests.RequestException,
        subprocess.CalledProcessError,
        ValueError,
    ) as error:
        report(status="stopped", reason=type(error).__name__)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
