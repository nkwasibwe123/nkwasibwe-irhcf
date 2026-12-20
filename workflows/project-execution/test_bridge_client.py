from __future__ import annotations

import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from bridge_client import (
    build_task_text,
    execute_irhcf_task,
    normalize_bridge_base_url,
)


class BridgeClientTests(unittest.TestCase):
    def test_bridge_url_requires_tls_except_loopback(self):
        self.assertEqual(
            normalize_bridge_base_url("https://irhcf.example.com/internal/workflow-bridge/"),
            "https://irhcf.example.com/internal/workflow-bridge",
        )
        self.assertEqual(
            normalize_bridge_base_url("http://127.0.0.1:3000/internal/workflow-bridge"),
            "http://127.0.0.1:3000/internal/workflow-bridge",
        )
        with self.assertRaises(ValueError):
            normalize_bridge_base_url("http://irhcf.example.com/internal/workflow-bridge")
        with self.assertRaises(ValueError):
            normalize_bridge_base_url("https://user:pass@example.com/bridge")

    def test_build_task_text_preserves_each_requirement(self):
        text = build_task_text({
            "description": "Create a website",
            "requirements": [
                {"id": "R1", "text": "Use responsive design"},
                {"id": "R2", "text": "Include accessible navigation"},
            ],
        })
        self.assertIn("[R1] Use responsive design", text)
        self.assertIn("[R2] Include accessible navigation", text)

    def test_submits_polls_and_requires_persisted_verification(self):
        state = {"polls": 0, "authorization": set(), "submitted": None}

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def _send(self, status, payload):
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_POST(self):
                state["authorization"].add(self.headers.get("Authorization"))
                length = int(self.headers.get("Content-Length", "0"))
                state["submitted"] = json.loads(self.rfile.read(length))
                self._send(201, {"success": True, "created": True, "taskId": 73, "status": "PLANNED"})

            def do_GET(self):
                state["authorization"].add(self.headers.get("Authorization"))
                state["polls"] += 1
                if state["polls"] == 1:
                    self._send(200, {"success": True, "task": {
                        "taskId": 73, "status": "RUNNING", "progress": 40,
                        "progressMessage": "Working", "verification": {"verified": False}
                    }})
                else:
                    self._send(200, {"success": True, "task": {
                        "taskId": 73, "status": "COMPLETED", "progress": 100,
                        "progressMessage": "Verified", "verification": {
                            "verified": True,
                            "reason": "Every requirement passed.",
                            "requirementCoverage": {"verified": True, "total": 2, "implemented": 2}
                        }
                    }})

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)

        with patch("bridge_client.time.sleep", return_value=None):
            result = execute_irhcf_task(
                {
                    "requestId": "workflow-request-73",
                    "userId": "account-5",
                    "description": "Create a responsive site",
                    "requirements": [{"id": "R1", "text": "Responsive"}, {"id": "R2", "text": "Accessible"}],
                },
                bridge_url=f"http://127.0.0.1:{server.server_port}/internal/workflow-bridge",
                bridge_token="x" * 40,
                poll_timeout_seconds=30,
                initial_poll_seconds=0.01,
            )

        self.assertTrue(result["success"])
        self.assertEqual(result["taskId"], 73)
        self.assertEqual(state["polls"], 2)
        self.assertEqual(state["submitted"]["requestId"], "workflow-request-73")
        self.assertIn("Bearer " + "x" * 40, state["authorization"])
        self.assertIn("[R2] Accessible", state["submitted"]["task"])

    def test_rejects_completed_task_without_verification(self):
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def _send(self, payload):
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                self.rfile.read(length)
                self._send({"success": True, "taskId": 74})

            def do_GET(self):
                self._send({"success": True, "task": {
                    "taskId": 74, "status": "COMPLETED", "progress": 100,
                    "verification": {"verified": False, "requirementCoverage": {"verified": False}}
                }})

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)

        with self.assertRaisesRegex(RuntimeError, "without complete persisted verification"):
            execute_irhcf_task(
                {
                    "requestId": "workflow-request-74",
                    "userId": "account-5",
                    "description": "Test",
                    "requirements": [{"id": "R1", "text": "Must pass"}],
                },
                bridge_url=f"http://127.0.0.1:{server.server_port}/internal/workflow-bridge",
                bridge_token="y" * 40,
                poll_timeout_seconds=30,
            )


if __name__ == "__main__":
    unittest.main()
