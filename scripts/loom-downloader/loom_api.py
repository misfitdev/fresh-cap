import base64
import json
import re
import time
from dataclasses import dataclass
from email.utils import parsedate_to_datetime

LOOM = "https://www.loom.com"
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{10,64}")


class DownloadError(Exception):
    pass


class SessionExpired(DownloadError):
    pass


class RateLimited(DownloadError):
    pass


@dataclass(frozen=True)
class Video:
    id: str
    owner: str
    title: str


def retry_after_seconds(header):
    if not header:
        return None
    if header.isdecimal():
        return int(header)
    try:
        return max(0, parsedate_to_datetime(header).timestamp() - time.time())
    except (ValueError, OverflowError, TypeError):
        return None


def graphql(session, operation, query, variables, route=None):
    headers = {
        "Origin": LOOM,
        "apollographql-client-name": "web",
        "graphql-operation-name": operation,
    }
    if route:
        kind, identifier = route
        entity = json.dumps({"entityType": kind, "entityId": identifier}).encode()
        headers["X-Loom-Entity-Routing"] = base64.b64encode(entity).decode().rstrip("=")
    with session.post(
        f"{LOOM}/graphql",
        headers=headers,
        json={"operationName": operation, "query": query, "variables": variables},
        timeout=(10, 30),
        allow_redirects=False,
    ) as response:
        if response.status_code == 401 or response.is_redirect:
            raise SessionExpired("Loom sign-in expired. Refresh the session secret.")
        if response.status_code == 429:
            raise RateLimited(
                "Loom rate limited the job. Restart after the limit clears."
            )
        if response.status_code != 200:
            raise DownloadError(
                f"{operation}: Loom returned HTTP {response.status_code}"
            )
        result = response.json()
    errors = result.get("errors") or []
    if any(
        (e.get("extensions") or {}).get("code") == "UNAUTHENTICATED" for e in errors
    ):
        raise SessionExpired("Loom sign-in expired. Refresh the session secret.")
    if errors or not isinstance(result.get("data"), dict):
        raise DownloadError(f"{operation}: Loom rejected the request")
    return result["data"]
