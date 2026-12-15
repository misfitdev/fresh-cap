import argparse
import hashlib
import json
import os
import re
from collections import defaultdict, deque
from pathlib import Path
from urllib.parse import urlsplit

import requests
from download import report, workspace_prefix
from google.api_core.exceptions import GoogleAPIError
from google.auth.exceptions import GoogleAuthError
from google.cloud import storage
from loom_api import VIDEO_ID, DownloadError

CAP_ID = re.compile(r"[A-Za-z0-9_-]{15}")


def folder_order(folders):
    children = defaultdict(list)
    ids = set()
    names = set()
    for folder in folders:
        identifier = folder["id"]
        name = checked_name(folder["name"])
        parent = folder["parent_id"]
        sibling = (parent, name.casefold())
        if identifier in ids or sibling in names:
            raise DownloadError(f"Ambiguous source folder: {name}")
        ids.add(identifier)
        names.add(sibling)
        children[parent].append(folder)
    queue = deque(children.get(None, []))
    ordered = []
    while queue:
        folder = queue.popleft()
        ordered.append(folder)
        queue.extend(children.get(folder["id"], []))
    if len(ordered) != len(folders):
        raise DownloadError("Source folders contain a missing parent or a cycle")
    return ordered


def checked_name(value):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > 255:
        raise DownloadError(
            "A source space or folder name cannot be represented in Fresh Cap"
        )
    return value.strip()


def load_manifest(source, workspace):
    prefix = workspace_prefix(workspace)
    if source.startswith("gs://"):
        url = urlsplit(source)
        key = url.path.removeprefix("/")
        if (
            not url.hostname
            or not key.startswith(f"{prefix}/structure-")
            or "/" in key[len(prefix) + 1 :]
        ):
            raise DownloadError("Manifest is outside the selected Loom workspace")
        data = storage.Client().bucket(url.hostname).blob(key).download_as_text()
    else:
        data = Path(source).read_text()
    manifest = json.loads(data)
    if manifest.get("version") != 1 or manifest.get("workspace") != workspace:
        raise DownloadError("Manifest format or source workspace does not match")
    if manifest.get("incomplete_spaces"):
        raise DownloadError(
            "Discovery found incomplete spaces. Resolve those before restoring this manifest."
        )
    return manifest


def restore_plan(manifest, mapped):
    source_ids = {row["id"] for row in manifest["videos"]}
    if not mapped.keys() <= source_ids or len(set(mapped.values())) != len(mapped):
        raise DownloadError(
            "Video map must use unique Cap IDs and Loom IDs in this manifest"
        )
    if any(
        not isinstance(value, str) or not CAP_ID.fullmatch(value)
        for value in mapped.values()
    ):
        raise DownloadError("Video map contains an invalid Cap recording ID")
    names = set()
    space_ids = set()
    assigned_folders = set()
    plan = []
    for source in manifest["spaces"]:
        name = checked_name(source["name"])
        if name.casefold() in names or source["id"] in space_ids:
            raise DownloadError(f"Ambiguous source space: {name}")
        names.add(name.casefold())
        space_ids.add(source["id"])
        folders = folder_order(source["folders"])
        folder_ids = {folder["id"] for folder in folders}
        if folder_ids & assigned_folders:
            raise DownloadError("A source folder appears in more than one space")
        assigned_folders.update(folder_ids)
        placements = {}
        for placement in source["placements"]:
            video = placement["video_id"]
            folder = placement["folder_id"]
            if not VIDEO_ID.fullmatch(video) or video not in source_ids:
                raise DownloadError("A source placement is missing its video")
            if folder is not None and folder not in folder_ids:
                raise DownloadError("A source placement is missing its folder")
            if video in placements and placements[video] != folder:
                raise DownloadError(
                    f"Loom video {video} appears in multiple folders in space {name}"
                )
            placements[video] = folder
        plan.append((source, folders, placements))
    return plan


def match_named(rows, name):
    matches = [row for row in rows if row["name"].casefold() == name.casefold()]
    if len(matches) > 1 or (matches and matches[0]["name"] != name):
        raise DownloadError(f"Ambiguous Fresh Cap resource name: {name}")
    return matches[0] if matches else None


class FreshCap:
    def __init__(self, base, org, token):
        url = urlsplit(base)
        if (
            url.scheme != "https"
            or not url.hostname
            or url.username is not None
            or url.password is not None
            or url.path not in ("", "/")
            or url.query
            or url.fragment
        ):
            raise DownloadError("Provide the Fresh Cap HTTPS origin")
        if org is not None and not CAP_ID.fullmatch(org):
            raise DownloadError("Provide the Fresh Cap organization ID")
        self.base = base.rstrip("/") + "/api/v1"
        self.org = org
        self.resources = f"/organizations/{org}"
        self.token = token

    def request(
        self, method, path, *, payload=None, params=None, key=None, confirmed=False
    ):
        headers = {"Authorization": f"Bearer {self.token}"}
        if key is not None:
            headers["Idempotency-Key"] = hashlib.sha256(
                f"loom-restore/{self.org}/{path}/{key}".encode()
            ).hexdigest()
        if confirmed:
            headers["X-Cap-Confirmation"] = "user"
        with requests.request(
            method,
            self.base + path,
            headers=headers,
            json=payload,
            params=params,
            timeout=(10, 45),
            allow_redirects=False,
        ) as response:
            if not response.ok or response.is_redirect:
                raise DownloadError(
                    f"Fresh Cap rejected {method} {path} (HTTP {response.status_code})"
                )
            return response.json()


def restore(cap, workspace, plan, mapped, titles, dry_run):
    for video in mapped.values():
        existing = cap.request("GET", f"/caps/{video}")
        if existing["organizationId"] != cap.org or existing["access"] != "owned":
            raise DownloadError(
                f"Cap recording {video} must belong to this organization and API key owner"
            )
    spaces_path = cap.resources + "/spaces"
    folders_path = cap.resources + "/folders"
    destination = cap.request("GET", spaces_path)["spaces"]
    restored_folders = {}
    awaiting = set()
    for source, folders, placements in plan:
        name = checked_name(source["name"])
        existing = match_named(destination, name)
        if existing:
            if (
                existing["privacy"] != "Public"
                or existing["public"]
                or existing["protected"]
            ):
                raise DownloadError(
                    f"Existing space {name} has different access settings"
                )
            space = existing["id"]
        elif dry_run:
            space = None
        else:
            space = cap.request(
                "POST",
                spaces_path,
                payload={"name": name, "privacy": "Public", "public": False},
                key=f"{workspace}/{source['id']}",
            )["resource"]["id"]
        report(
            status="space_planned" if dry_run else "space_ready",
            name=name,
        )
        folder_paths = {None: []}
        destination_folders = defaultdict(list)
        if space:
            for folder in cap.request("GET", folders_path, params={"spaceId": space})[
                "folders"
            ]:
                destination_folders[folder.get("parentId")].append(folder)
        for folder in folders:
            parent = folder["parent_id"]
            parent_id = restored_folders.get(parent)
            title = checked_name(folder["name"])
            existing = (
                None
                if parent and not parent_id
                else match_named(destination_folders[parent_id], title)
            )
            if existing:
                if existing["public"]:
                    raise DownloadError(
                        f"Existing folder {title} is published to the internet"
                    )
                folder_id = existing["id"]
            elif dry_run:
                folder_id = None
            else:
                folder_id = cap.request(
                    "POST",
                    folders_path,
                    payload={
                        "name": title,
                        "parentId": parent_id,
                        "spaceId": space,
                        "public": False,
                    },
                    key=f"{workspace}/{source['id']}/{folder['id']}",
                )["resource"]["id"]
            restored_folders[folder["id"]] = folder_id
            folder_paths[folder["id"]] = [*folder_paths[parent], title]
            report(
                status="folder_planned" if dry_run else "folder_ready",
                space=name,
                folder=folder_paths[folder["id"]],
            )
        for video, folder in placements.items():
            cap_video = mapped.get(video)
            if not cap_video:
                awaiting.add(video)
            if cap_video and not dry_run:
                cap.request(
                    "PUT",
                    f"/caps/{cap_video}/shares/spaces/{space}",
                    payload={"folderId": restored_folders.get(folder)},
                    key=f"{workspace}/{video}/{source['id']}/{folder or 'root'}",
                )
            report(
                status="placement_planned"
                if dry_run
                else "placed"
                if cap_video
                else "awaiting_video",
                title=titles[video],
                space=name,
                folder=folder_paths[folder],
            )
    report(
        status="structure_planned" if dry_run else "structure_restored",
        spaces=len(plan),
        folders=len(restored_folders),
        awaiting_videos=len(awaiting),
    )


def main():
    parser = argparse.ArgumentParser(
        description="Restore a Loom space and folder manifest into Fresh Cap"
    )
    parser.add_argument("--workspace", required=True, help="Source Loom workspace ID")
    parser.add_argument(
        "--manifest", required=True, help="Structure JSON path or gs:// URL"
    )
    parser.add_argument("--cap-url", required=True)
    parser.add_argument(
        "--cap-org", required=True, help="Destination Fresh Cap organization ID"
    )
    parser.add_argument(
        "--video-map",
        type=Path,
        help="JSON object mapping Loom IDs to already imported Cap IDs",
    )
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    try:
        token = os.environ.get("CAP_API_KEY") or os.environ.get("CAP_AGENT_TOKEN")
        if not token:
            raise DownloadError(
                "Set CAP_API_KEY to a Cap CLI access key for the destination"
            )
        mapped = json.loads(args.video_map.read_text()) if args.video_map else {}
        if not isinstance(mapped, dict):
            raise DownloadError("Video map must be a JSON object")
        cap = FreshCap(args.cap_url, args.cap_org, token)
        manifest = load_manifest(args.manifest, args.workspace)
        restore(
            cap,
            args.workspace,
            restore_plan(manifest, mapped),
            mapped,
            {
                video["id"]: video.get("title") or "Untitled video"
                for video in manifest["videos"]
            },
            args.dry_run,
        )
    except DownloadError as error:
        report(status="stopped", reason=str(error))
        return 1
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
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
