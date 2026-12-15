import unittest

from import_staged import parse_gcs_target, selected_plan
from loom_api import DownloadError


class GcsTargetTests(unittest.TestCase):
    def test_accepts_the_same_bucket_and_key_in_both_gcs_url_styles(self):
        for url in (
            "https://storage.googleapis.com/example-recordings/owner/video/raw%20file.mp4",
            "https://example-recordings.storage.googleapis.com/owner/video/raw%20file.mp4",
        ):
            parse_gcs_target(
                {"type": "put", "url": url},
                "owner/video/raw file.mp4",
                "example-recordings",
            )

    def test_rejects_a_different_bucket_or_key(self):
        for url in (
            "https://storage.googleapis.com/other-recordings/owner/video/raw.mp4",
            "https://storage.googleapis.com/example-recordings/other/video/raw.mp4",
        ):
            with self.assertRaises(DownloadError):
                parse_gcs_target(
                    {"type": "put", "url": url},
                    "owner/video/raw.mp4",
                    "example-recordings",
                )

    def test_limited_import_keeps_nested_paths_and_every_space_placement(self):
        root = {"id": "root-folder", "parent_id": None}
        child = {"id": "child-folder", "parent_id": "root-folder"}
        unused = {"id": "unused-folder", "parent_id": "root-folder"}
        space = {"name": "All Example"}
        other_space = {"name": "Product Demos"}
        empty = {"name": "Empty"}
        plan = [
            (
                space,
                [root, child, unused],
                {"video": "child-folder", "another": "unused-folder"},
            ),
            (other_space, [], {"video": None}),
            (empty, [], {}),
        ]
        self.assertEqual(
            selected_plan(plan, {"video": "cap-id"}, True),
            [
                (space, [root, child], {"video": "child-folder"}),
                (other_space, [], {"video": None}),
            ],
        )
        self.assertEqual(
            selected_plan(plan, {"video": "cap-id"}, False)[-1],
            (empty, [], {}),
        )
