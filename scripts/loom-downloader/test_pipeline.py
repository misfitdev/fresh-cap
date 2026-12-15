import unittest
from concurrent.futures import ThreadPoolExecutor
from queue import Queue
from threading import Barrier, Event

from pipeline import pending_videos, prepare_scope, scope_rows


class PipelineScopeTest(unittest.TestCase):
    def setUp(self):
        self.rows = [{"id": name} for name in ("a", "b", "c", "d", "e")]

    def test_full_scope_preserves_manifest_order(self):
        self.assertEqual(scope_rows(self.rows, {"b", "e"}, None), self.rows)

    def test_limited_scope_reuses_staged_media_before_downloading_new_files(self):
        selection = scope_rows(self.rows, {"b", "e"}, 3)
        self.assertEqual([row["id"] for row in selection], ["b", "e", "a"])

    def test_limited_retry_keeps_the_same_selection_after_staging(self):
        initial = scope_rows(self.rows, {"b", "e"}, 3)
        resumed = scope_rows(self.rows, {"a", "b", "e"}, 3)
        self.assertEqual({row["id"] for row in resumed}, {row["id"] for row in initial})

    def test_prepare_limit_only_counts_unstaged_recordings(self):
        selection = prepare_scope(self.rows, {"a", "c"}, 2)
        self.assertEqual([row["id"] for row in selection], ["b", "d"])

    def test_prepare_with_no_limit_includes_every_unstaged_recording(self):
        selection = prepare_scope(self.rows, {"b", "e"}, None)
        self.assertEqual([row["id"] for row in selection], ["a", "c", "d"])


class DownloadQueueTest(unittest.TestCase):
    def test_workers_claim_each_item_once(self):
        items = list(range(10))
        work = Queue()
        for item in items:
            work.put_nowait(item)
        stopped = Event()
        started = Barrier(3)

        def consume():
            videos = pending_videos(work, stopped)
            first = next(videos)
            started.wait(timeout=5)
            return [first, *videos]

        with ThreadPoolExecutor(max_workers=3) as executor:
            workers = [executor.submit(consume) for _ in range(3)]
            claimed = [item for worker in workers for item in worker.result()]
        self.assertCountEqual(claimed, items)

    def test_worker_stops_taking_items_after_rate_limit(self):
        work = Queue()
        work.put_nowait("first")
        work.put_nowait("next")
        stopped = Event()
        videos = pending_videos(work, stopped)
        self.assertEqual(next(videos), "first")
        stopped.set()
        self.assertEqual(list(videos), [])
        self.assertEqual(work.get_nowait(), "next")
