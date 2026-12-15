import unittest

from handoff import hierarchy, import_group, upload_key
from loom_api import DownloadError


class HandoffTest(unittest.TestCase):
    def test_video_appears_in_each_space_with_its_own_path(self):
        video = "1" * 32
        manifest = {
            "videos": [{"id": video}],
            "spaces": [
                {
                    "id": "space-1",
                    "name": "All Example",
                    "folders": [
                        {"id": "folder-2", "name": "Schedule", "parent_id": "folder-1"},
                        {"id": "folder-1", "name": "Product", "parent_id": None},
                        {"id": "folder-3", "name": "Empty", "parent_id": None},
                    ],
                    "placements": [{"video_id": video, "folder_id": "folder-2"}],
                },
                {
                    "id": "space-2",
                    "name": "Product Demos",
                    "folders": [],
                    "placements": [{"video_id": video, "folder_id": None}],
                },
            ],
        }
        paths, video_paths = hierarchy(manifest)
        self.assertIn({"space": "All Example", "folders": ["Empty"]}, paths)
        self.assertEqual(
            video_paths[video],
            [
                {"space": "All Example", "folders": ["Product", "Schedule"]},
                {"space": "Product Demos", "folders": []},
            ],
        )

    def test_allocated_path_is_exact(self):
        video = "v" * 15
        owner = "u" * 15
        key = f"{owner}/{video}/raw-upload.mp4"
        self.assertEqual(upload_key({"rawKey": key, "videoId": video}), key)
        for invalid in (
            f"loom-staging/{video}/raw-upload.mp4",
            f"{owner}/{'o' * 15}/raw-upload.mp4",
            f"{owner}/{video}/other.mp4",
            f"{owner}/{video}/../raw-upload.mp4",
        ):
            with self.subTest(path=invalid), self.assertRaises(DownloadError):
                upload_key({"rawKey": invalid, "videoId": video})


class ImportBatchTest(unittest.TestCase):
    def test_group_only_uses_available_batch_slots(self):
        entries = iter(range(5))
        self.assertEqual(import_group(entries, 3, 3, ["in-flight"]), [0, 1])
        self.assertEqual(import_group(entries, 3, 3, range(3)), [])
        self.assertEqual(import_group(entries, 3, 3, []), [2, 3, 4])

    def test_group_respects_worker_limit(self):
        entries = iter(range(5))
        self.assertEqual(import_group(entries, 2, 4, []), [0, 1])
