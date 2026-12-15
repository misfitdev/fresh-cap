import json
import unittest
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import requests
from download import request_media
from handoff import Handoff, RetryableHandoffError
from loom_api import DownloadError


@contextmanager
def endpoint(responses):
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.respond(None)

        def do_POST(self):
            self.respond(
                json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            )

        def respond(self, payload):
            calls.append(payload)
            status, retry_after = responses[len(calls) - 1]
            self.send_response(status)
            if retry_after is not None:
                self.send_header("Retry-After", str(retry_after))
            self.end_headers()
            self.wfile.write(b'{"status":"already-processing"}')

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", calls
        finally:
            server.shutdown()
            thread.join()


class HandoffRetryTests(unittest.TestCase):
    def test_finalize_retries_same_recording_after_503(self):
        with endpoint([(503, 0), (200, None)]) as (url, calls):
            api = Handoff("https://cap.example", "a" * 15, "test-secret")
            api.url = url
            payload = {"title": "Recording", "loomVideo": "abc"}
            self.assertEqual(
                api.request("complete", **payload)["status"], "already-processing"
            )
            self.assertEqual(
                calls, [{"action": "complete", "org": "a" * 15, **payload}] * 2
            )

    def test_finalize_keeps_permanent_rejections(self):
        with endpoint([(403, None)]) as (url, calls):
            api = Handoff("https://cap.example", "a" * 15, "test-secret")
            api.url = url
            with self.assertRaisesRegex(DownloadError, "HTTP 403"):
                api.request("complete", title="Recording")
            self.assertEqual(len(calls), 1)

    def test_finalize_leaves_a_long_retry_after_for_a_later_run(self):
        with endpoint([(429, 120)]) as (url, calls):
            api = Handoff("https://cap.example", "a" * 15, "test-secret")
            api.url = url
            with self.assertRaises(RetryableHandoffError):
                api.request("complete", title="Recording")
            self.assertEqual(len(calls), 1)


class MediaRetryTests(unittest.TestCase):
    def test_retries_media_request_after_503(self):
        with (
            endpoint([(503, 0), (200, None)]) as (url, calls),
            requests.Session() as media,
        ):
            with request_media(media, url) as response:
                self.assertEqual(response.status_code, 200)
            self.assertEqual(len(calls), 2)
