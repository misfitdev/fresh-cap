import re
from urllib.parse import urlsplit
from uuid import UUID

from loom_api import (
    VIDEO_ID,
    DownloadError,
    RateLimited,
    SessionExpired,
    Video,
    graphql,
)

PAGE_SIZE = 50
WORKSPACE_QUERY = """
query SelectedWorkspaceMembership {
  selectedWorkspaceMembership {
    __typename
    ... on SelectedWorkspaceMembershipResponsePayload {
      workspaceMembership { organization { id guid } }
    }
  }
}
"""
OPEN_SPACES_QUERY = """
query GetOpenSpaces($first: Int!, $after: String) {
  getOpenSpaces {
    ... on GetOpenSpacesPayload {
      spaces(first: $first, after: $after) {
        edges { node { id name workspace_id workspace_idv2 } }
        pageInfo { endCursor hasNextPage }
      }
    }
  }
}
"""
SPACE_QUERY = """
query GetSpaceInfo($spaceId: ID!) {
  getSpace(spaceId: $spaceId) {
    ... on GetSpacePayload {
      space { id name privacy workspace_id workspace_idv2 totalFolders totalVideos }
    }
  }
}
"""
FOLDERS_QUERY = """
query GetPublishedFolders($first: Int!, $after: String, $space: String!, $folder: String, $workspace: ID) {
  getPublishedFolders {
    ... on GetPublishedFoldersPayload {
      folders(first: $first, after: $after, source: SPACE, sourceValue: $space,
              parentFolderId: $folder, workspaceId: $workspace, sortType: RECENT, sortOrder: DESC) {
        edges { node { id name ... on RegularUserFolder { space { id } parent_folder { id } } } }
        pageInfo { endCursor hasNextPage }
      }
    }
  }
}
"""
VIDEOS_QUERY = """
query GetLoomsForLibrary($first: Int!, $after: String, $space: String!, $folder: String) {
  getLooms {
    ... on GetLoomsPayload {
      videos(first: $first, after: $after, source: SPACE, sourceValue: $space,
             folderId: $folder, sortType: RECENT, sortOrder: DESC) {
        edges { node { id name organization_idv2 organization { id guid } owner { email } } }
        pageInfo { endCursor hasNextPage }
      }
    }
  }
}
"""


def space_id(value):
    from_url = "://" in value
    if from_url:
        url = urlsplit(value)
        match = re.fullmatch(r"/spaces/([^/]+)/?", url.path)
        if (
            url.scheme != "https"
            or url.hostname not in ("www.loom.com", "loom.com")
            or not match
        ):
            raise DownloadError("Expected a Loom space URL")
        value = match[1]
    if value.isascii() and value.isdecimal():
        return value
    try:
        return str(UUID(value))
    except ValueError:
        slug_id = re.fullmatch(r"[a-z0-9-]+-(\d+)", value) if from_url else None
        if slug_id:
            return slug_id[1]
        raise DownloadError("Expected a Loom space ID or URL") from None


def iter_nodes(fetch_page):
    cursor = None
    seen = set()
    while True:
        page = fetch_page(cursor)
        if not isinstance(page, dict) or not isinstance(page.get("edges"), list):
            raise DownloadError("Loom did not provide the requested collection")
        for edge in page["edges"]:
            node = (edge or {}).get("node")
            if not isinstance(node, dict):
                raise DownloadError("Loom returned an unavailable item in a collection")
            yield node
        info = page.get("pageInfo") or {}
        if info.get("hasNextPage") is False:
            return
        cursor = info.get("endCursor")
        if info.get("hasNextPage") is not True or not cursor or cursor in seen:
            raise DownloadError("Loom returned an incomplete or repeated page cursor")
        seen.add(cursor)


def collection(session, operation, query, container, field, route, **variables):
    def fetch_page(cursor):
        data = graphql(
            session,
            operation,
            query,
            {**variables, "first": PAGE_SIZE, "after": cursor},
            route,
        )
        return (data.get(container) or {}).get(field)

    return iter_nodes(fetch_page)


def workspace_ids(session, configured):
    data = graphql(session, "SelectedWorkspaceMembership", WORKSPACE_QUERY, {})
    result = data.get("selectedWorkspaceMembership") or {}
    if result.get("__typename") == "UserNotAuthorizedError":
        raise SessionExpired("Loom sign-in expired. Refresh the session secret.")
    membership = result.get("workspaceMembership") or {}
    organization = membership.get("organization") or {}
    identifiers = {
        str(value)
        for value in (organization.get("id"), organization.get("guid"))
        if value is not None
    }
    if configured not in identifiers:
        raise DownloadError(
            "The saved Loom session is not selected in the requested workspace. Sign into that workspace and save a new session."
        )
    return identifiers


def belongs_to_workspace(space, identifiers):
    return any(
        str(space.get(key)) in identifiers for key in ("workspace_id", "workspace_idv2")
    )


def folder_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        raise DownloadError("Loom returned an invalid folder ID")
    return value


def list_spaces(session, workspace, identifiers):
    route = ("workspace", workspace)
    opened = collection(
        session, "GetOpenSpaces", OPEN_SPACES_QUERY, "getOpenSpaces", "spaces", route
    )
    spaces = {}
    for space in opened:
        if not space or not belongs_to_workspace(space, identifiers):
            raise DownloadError("Loom returned an unverified workspace space")
        identifier = space_id(space["id"])
        spaces[identifier] = space.get("name")
    return spaces


def walk_space(session, workspace, identifiers, requested):
    data = graphql(
        session,
        "GetSpaceInfo",
        SPACE_QUERY,
        {"spaceId": requested},
        ("space", requested),
    )
    space = (data.get("getSpace") or {}).get("space")
    if not space or not belongs_to_workspace(space, identifiers):
        raise DownloadError(
            "The Loom space is inaccessible or belongs to another workspace"
        )
    if space.get("privacy") != "workspace":
        raise DownloadError(
            "This Loom space is closed or its privacy could not be verified"
        )
    identifier = space_id(space["id"])
    route = ("space", identifier)
    pending = [None]
    folders = {}
    videos = {}
    placements = set()
    while pending:
        parent = pending.pop()
        for folder in collection(
            session,
            "GetPublishedFolders",
            FOLDERS_QUERY,
            "getPublishedFolders",
            "folders",
            route,
            space=identifier,
            folder=parent,
            workspace=workspace,
        ):
            identifier_in_space = folder_id(folder["id"])
            actual_space = (folder.get("space") or {}).get("id")
            if actual_space is not None and space_id(actual_space) != identifier:
                raise DownloadError("Loom returned a folder from another space")
            if identifier_in_space not in folders:
                source_parent = (folder.get("parent_folder") or {}).get("id")
                folders[identifier_in_space] = {
                    "id": identifier_in_space,
                    "name": folder["name"],
                    "parent_id": folder_id(source_parent)
                    if source_parent is not None
                    else parent,
                }
                pending.append(identifier_in_space)
        for node in collection(
            session,
            "GetLoomsForLibrary",
            VIDEOS_QUERY,
            "getLooms",
            "videos",
            route,
            space=identifier,
            folder=parent,
        ):
            video = node["id"]
            if not VIDEO_ID.fullmatch(video):
                raise DownloadError("Loom returned an invalid video ID")
            organization = node.get("organization") or {}
            video_workspaces = {
                str(value)
                for value in (
                    node.get("organization_idv2"),
                    organization.get("id"),
                    organization.get("guid"),
                )
                if value is not None
            }
            if video_workspaces and not (video_workspaces & identifiers):
                raise DownloadError(
                    "Loom returned a recording owned by another workspace"
                )
            videos[video] = Video(
                video,
                (node.get("owner") or {}).get("email") or "",
                node.get("name") or "",
            )
            placements.add((video, parent))
    incomplete = any(
        isinstance(expected, int) and found < expected
        for found, expected in (
            (len(videos), space.get("totalVideos")),
            (len(folders), space.get("totalFolders")),
        )
    )
    return space, folders, videos, placements, incomplete


def space_structure(space, folders, placements):
    nested = {video for video, folder in placements if folder is not None}
    return {
        "id": space_id(space["id"]),
        "name": space["name"],
        "folders": [folders[identifier] for identifier in sorted(folders)],
        "placements": [
            {"video_id": video, "folder_id": folder}
            for video, folder in sorted(
                placements, key=lambda entry: (entry[0], entry[1] or "")
            )
            if folder is not None or video not in nested
        ],
    }


def discover_videos(session, workspace, requested, report):
    identifiers = workspace_ids(session, workspace)
    spaces = (
        dict.fromkeys(map(space_id, requested))
        if requested
        else list_spaces(session, workspace, identifiers)
    )
    videos = {}
    structure = []
    incomplete = 0
    for number, (identifier, name) in enumerate(spaces.items(), 1):
        try:
            space, folders, found, placements, partial = walk_space(
                session, workspace, identifiers, identifier
            )
        except (SessionExpired, RateLimited):
            raise
        except DownloadError as error:
            incomplete += 1
            report(
                status="space_failed", name=name or f"Space {number}", reason=str(error)
            )
            continue
        videos.update(found)
        structure.append(space_structure(space, folders, placements))
        incomplete += int(partial)
        report(
            status="space_incomplete" if partial else "space_discovered",
            name=space.get("name"),
            folders=len(folders),
            videos=len(found),
            loom_reported_folders=space.get("totalFolders"),
            loom_reported_videos=space.get("totalVideos"),
        )
    report(
        status="discovery_finished",
        spaces=len(spaces),
        videos=len(videos),
        incomplete_spaces=incomplete,
    )
    return videos.values(), sorted(structure, key=lambda space: space["id"]), incomplete
