import unittest

from discover import belongs_to_workspace, folder_id, iter_nodes, space_id
from loom_api import DownloadError


class SpaceDiscoveryTests(unittest.TestCase):
    def test_preserves_loom_folder_ids_without_reformatting(self):
        identifier = "0123456789abcdef0123456789abcdef"
        self.assertEqual(folder_id(identifier), identifier)

    def test_extracts_the_entire_uuid_from_a_space_url(self):
        identifier = "00000000-0014-8000-8000-000000000123"
        self.assertEqual(
            space_id(f"https://www.loom.com/spaces/{identifier}"), identifier
        )

    def test_accepts_legacy_space_slugs_and_rejects_folder_urls(self):
        self.assertEqual(space_id("https://www.loom.com/spaces/sales-team-123"), "123")
        with self.assertRaises(DownloadError):
            space_id("https://www.loom.com/spaces/123/folders/sales-456")

    def test_checks_workspace_identity(self):
        self.assertTrue(belongs_to_workspace({"workspace_id": 25}, {"25"}))
        self.assertFalse(belongs_to_workspace({"workspace_idv2": "other"}, {"example"}))
        self.assertFalse(belongs_to_workspace({}, {"example"}))

    def test_walks_to_the_last_page(self):
        pages = {
            None: {
                "edges": [{"node": {"id": 1}}],
                "pageInfo": {"hasNextPage": True, "endCursor": "next"},
            },
            "next": {
                "edges": [{"node": {"id": 2}}],
                "pageInfo": {"hasNextPage": False},
            },
        }
        self.assertEqual(list(iter_nodes(pages.__getitem__)), [{"id": 1}, {"id": 2}])

    def test_fails_when_a_pagination_cursor_repeats(self):
        page = {"edges": [], "pageInfo": {"hasNextPage": True, "endCursor": "same"}}
        with self.assertRaisesRegex(DownloadError, "page cursor"):
            list(iter_nodes(dict.fromkeys((None, "same"), page).__getitem__))


if __name__ == "__main__":
    unittest.main()
