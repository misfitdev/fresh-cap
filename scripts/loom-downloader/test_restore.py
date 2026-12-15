import unittest

from discover import space_structure
from loom_api import DownloadError
from restore import folder_order, restore_plan

SPACE = "00000000-0014-8000-8000-000000000123"
VIDEO = "0123456789abcdef"
ROOT = {"id": "root-folder", "name": "Engineering", "parent_id": None}
NESTED = {"id": "child-folder", "name": "Onboarding", "parent_id": "root-folder"}


class RestorePlanTests(unittest.TestCase):
    def test_orders_parents_before_children(self):
        self.assertEqual(folder_order([NESTED, ROOT]), [ROOT, NESTED])

    def test_rejects_missing_parent(self):
        with self.assertRaisesRegex(DownloadError, "missing parent"):
            folder_order([NESTED])

    def test_rejects_duplicate_destination_names_under_the_same_parent(self):
        duplicate = {**ROOT, "id": "duplicate", "name": "engineering"}
        with self.assertRaisesRegex(DownloadError, "Ambiguous source folder"):
            folder_order([ROOT, duplicate])

    def test_prefers_the_explicit_folder_placement_over_a_root_listing(self):
        source = space_structure(
            {"id": SPACE, "name": "Example"},
            {folder["id"]: folder for folder in [ROOT, NESTED]},
            {(VIDEO, None), (VIDEO, NESTED["id"])},
        )
        self.assertEqual(
            source["placements"], [{"video_id": VIDEO, "folder_id": NESTED["id"]}]
        )
        self.assertEqual(
            restore_plan({"spaces": [source], "videos": [{"id": VIDEO}]}, {})[0][2],
            {VIDEO: NESTED["id"]},
        )

    def test_keeps_one_placement_per_space_for_a_shared_video(self):
        sources = [
            {
                "id": identifier,
                "name": identifier,
                "folders": [],
                "placements": [{"video_id": VIDEO, "folder_id": None}],
            }
            for identifier in ("design", "support")
        ]
        map_to_cap = {VIDEO: "abcdefghijklmno"}
        plan = restore_plan({"spaces": sources, "videos": [{"id": VIDEO}]}, map_to_cap)
        self.assertEqual([space[2] for space in plan], [{VIDEO: None}, {VIDEO: None}])
