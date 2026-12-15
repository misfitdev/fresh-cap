import argparse
import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from download import (
    DownloadCopyMissing,
    DownloadError,
    Video,
    brave_endpoint,
    download_copy_timeout,
    download_source_url,
    positive_int,
    read_inventory,
    read_session_cookies,
)


class InventoryTests(unittest.TestCase):
    def read(self, csv):
        return list(
            read_inventory(csv, "example", "Video ID", "Creator Email", "Video Title")
        )

    def test_deduplicates_ids_and_share_links(self):
        csv = (
            "Video ID,Creator Email,Video Title,Workspace ID\n"
            '0123456789abcdef,User@Example.com,"One, two",example\n'
            "https://www.loom.com/share/0123456789abcdef?x=y,,,example\n"
        )
        self.assertEqual(
            self.read(csv), [Video("0123456789abcdef", "user@example.com", "One, two")]
        )

    def test_rejects_another_workspace(self):
        with self.assertRaisesRegex(DownloadError, "belongs to another Loom workspace"):
            self.read("Video ID,Workspace ID\n0123456789abcdef,another-workspace\n")

    def test_reports_a_roster_without_video_ids(self):
        with self.assertRaisesRegex(
            DownloadError, "Inventory has no 'Video ID' column"
        ):
            self.read("Member,Role,Email address\nAlex,Admin,user@example.com\n")

    def test_rejects_conflicting_owner_mapping(self):
        with self.assertRaisesRegex(DownloadError, "Conflicting owners"):
            self.read(
                "Video ID,Creator Email\n"
                "0123456789abcdef,one@example.com\n"
                "0123456789abcdef,two@example.com\n"
            )

    def test_rejects_a_non_loom_link(self):
        with self.assertRaisesRegex(
            DownloadError, "Invalid Loom video ID or share URL"
        ):
            self.read("Video ID\nhttps://loom.com.example.com/share/0123456789abcdef\n")


class DownloadTimeoutTests(unittest.TestCase):
    def test_defaults_to_twenty_minutes(self):
        environment = os.environ.copy()
        environment.pop("DOWNLOAD_COPY_TIMEOUT", None)
        with patch.dict(os.environ, environment, clear=True):
            self.assertEqual(download_copy_timeout(), 1200)

    def test_reads_the_deploy_time_override_in_seconds(self):
        with patch.dict(os.environ, {"DOWNLOAD_COPY_TIMEOUT": "1800"}):
            self.assertEqual(download_copy_timeout(), 1800)

    def test_rejects_invalid_values(self):
        for value in ("0", "-1", "", "30m"):
            with (
                self.subTest(value=value),
                patch.dict(os.environ, {"DOWNLOAD_COPY_TIMEOUT": value}),
                self.assertRaisesRegex(DownloadError, "positive integer in seconds"),
            ):
                download_copy_timeout()


class DownloadSourceTests(unittest.TestCase):
    def test_extracts_the_signed_url_from_a_video_source(self):
        url = "https://example.com/recording.mp4"
        self.assertEqual(
            download_source_url({"__typename": "VideoSource", "url": url}), url
        )

    def test_missing_copy_is_eligible_for_regeneration(self):
        with self.assertRaises(DownloadCopyMissing):
            download_source_url({"__typename": "EntityNotFoundError"})

    def test_other_failures_do_not_trigger_regeneration(self):
        for result in (
            None,
            {"__typename": "UserNotAuthorizedError"},
            {"__typename": "VideoSource", "url": ""},
        ):
            with self.subTest(result=result), self.assertRaises(DownloadError) as error:
                download_source_url(result)
            self.assertNotIsInstance(error.exception, DownloadCopyMissing)


class LaunchInputTests(unittest.TestCase):
    def test_brave_endpoint_uses_loopback_and_the_browser_path(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "DevToolsActivePort"
            path.write_text("9222\n/devtools/browser/abc-123\n")
            self.assertEqual(
                brave_endpoint(path), "ws://127.0.0.1:9222/devtools/browser/abc-123"
            )

    def test_brave_endpoint_rejects_an_unexpected_path(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "DevToolsActivePort"
            path.write_text("9222\n//example.com/devtools/browser/abc-123\n")
            with self.assertRaisesRegex(DownloadError, "enable remote debugging"):
                brave_endpoint(path)

    def test_limit_must_be_positive(self):
        self.assertEqual(positive_int("3"), 3)
        with self.assertRaises(argparse.ArgumentTypeError):
            positive_int("0")

    def test_saved_session_uses_only_cookies_that_can_authenticate_to_loom(self):
        loom_cookie = {
            "name": "connect.sid",
            "value": "fixture",
            "domain": ".loom.com",
            "path": "/",
        }
        state = {
            "cookies": [
                loom_cookie,
                {**loom_cookie, "domain": "loom.com.example.com"},
                {**loom_cookie, "domain": "id.atlassian.com"},
                {**loom_cookie, "domain": "accounts.loom.com"},
            ],
            "origins": [{"origin": "https://id.atlassian.com"}],
        }
        with TemporaryDirectory() as directory:
            path = Path(directory) / "session.json"
            path.write_text(json.dumps(state))
            self.assertEqual(read_session_cookies(path), [loom_cookie])


if __name__ == "__main__":
    unittest.main()
