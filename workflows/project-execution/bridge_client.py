"""Authenticated client for the private IRHCF Task Engine bridge.

The Render task only orchestrates and polls. Project execution remains owned by
IRHCF's durable Task Engine. Retries reuse requestId for idempotent recovery.
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any
from urllib.parse import urlsplit

_REQUEST_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_ACTIVE_STATES = {
    "PLANNED", "RUNNING", "PAUSED", "WAITING_FOR_TOOL",
    "WAITING_FOR_USER", "REPAIRING", "VERIFYING",
}
_TERMINAL_FAILURE_STATES = {"FAILED", "CANCELLED"}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def normalize_bridge_base_url(value: str) -> str:
    url = urlsplit(str(value or "").strip())
    local_http = url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"}
    if not (url.scheme == "https" or local_http) or not url.netloc:
        raise ValueError("IRHCF_WORKFLOW_BRIDGE_URL must use HTTPS (HTTP is allowed only for localhost tests).")
    if url.username or url.password or url.query or url.fragment:
        raise ValueError("Workflow bridge URL must not contain credentials, query parameters, or fragments.")
    return str(value).strip().rstrip("/")


def build_task_text(request: dict[str, Any]) -> str:
    description = str(request["description"]).strip()
    lines = [description, "", "MANDATORY WORKFLOW REQUIREMENTS:"]
    for item in request["requirements"]:
        lines.append(f"[{item['id']}] {item['text']}")
    task_text = "\n".join(lines)
    if len(task_text) > 100000:
        raise ValueError("Combined project request exceeds the Task Engine storage limit.")
    return task_text


def _json_request(url: str, token: str, method: str, payload: dict[str, Any] | None, timeout: float) -> dict[str, Any]:
    data = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "Cache-Control": "no-store",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=timeout) as response:
            raw = response.read(1024 * 1024)
    except urllib.error.HTTPError as exc:
        # Never include response bodies or credentials in raised task errors.
        raise RuntimeError(f"IRHCF bridge returned HTTP {exc.code}.") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise RuntimeError("IRHCF bridge could not be reached; retry with the same requestId.") from None
    try:
        result = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise RuntimeError("IRHCF bridge returned an invalid JSON response.") from None
    if not isinstance(result, dict) or result.get("success") is not True:
        raise RuntimeError("IRHCF bridge rejected the workflow request.")
    return result


def _environment_bridge_config() -> tuple[str, str]:
    base_url = normalize_bridge_base_url(os.getenv("IRHCF_WORKFLOW_BRIDGE_URL", ""))
    token = os.getenv("IRHCF_WORKFLOW_BRIDGE_TOKEN", "")
    if len(token) < 32:
        raise ValueError("IRHCF_WORKFLOW_BRIDGE_TOKEN must be configured as a high-entropy secret.")
    return base_url, token


def submit_task_from_environment(
    request_id: str, user_id: str, task_text: str, session_id: str | None = None
) -> dict[str, Any]:
    """Short, replay-safe workflow step; secret is read from environment, not step input."""
    if not _REQUEST_ID.fullmatch(str(request_id or "")):
        raise ValueError("requestId must be 1-128 safe characters.")
    if not str(user_id or "").strip() or len(str(user_id)) > 128:
        raise ValueError("userId is required and must be at most 128 characters.")
    if not isinstance(task_text, str) or not task_text.strip() or len(task_text) > 100000:
        raise ValueError("task text is required and must be at most 100000 characters.")
    base_url, token = _environment_bridge_config()
    result = _json_request(
        base_url + "/v1/tasks",
        token,
        "POST",
        {
            "requestId": request_id,
            "userId": user_id,
            "task": task_text,
            "sessionId": session_id,
        },
        15,
    )
    task_id = result.get("taskId")
    if not isinstance(task_id, (str, int)) or not str(task_id).isdigit():
        raise RuntimeError("IRHCF bridge did not return a valid task ID.")
    return {"taskId": task_id, "created": result.get("created") is True, "status": result.get("status")}


def fetch_task_status_from_environment(task_id: int, user_id: str) -> dict[str, Any]:
    """One short status read; safe to replay as an individually persisted flow step."""
    if not isinstance(task_id, int) or task_id <= 0:
        raise ValueError("taskId must be a positive integer.")
    if not str(user_id or "").strip() or len(str(user_id)) > 128:
        raise ValueError("userId is required and must be at most 128 characters.")
    base_url, token = _environment_bridge_config()
    url = base_url + "/v1/tasks/" + str(task_id) + "?userId=" + urllib.parse.quote(user_id, safe="")
    result = _json_request(url, token, "GET", None, 15)
    task = result.get("task")
    if not isinstance(task, dict) or str(task.get("taskId")) != str(task_id):
        raise RuntimeError("IRHCF bridge returned a mismatched task identity.")
    return task


def execute_irhcf_task(
    request: dict[str, Any],
    *,
    bridge_url: str | None = None,
    bridge_token: str | None = None,
    poll_timeout_seconds: int | None = None,
    request_timeout_seconds: int = 15,
    initial_poll_seconds: float = 2,
) -> dict[str, Any]:
    """Create/recover a durable IRHCF task and poll until verified terminal state."""
    request_id = str(request.get("requestId") or "").strip()
    user_id = str(request.get("userId") or "").strip()
    if not _REQUEST_ID.fullmatch(request_id):
        raise ValueError("requestId must be 1-128 safe characters.")
    if not user_id or len(user_id) > 128:
        raise ValueError("userId is required and must be at most 128 characters.")

    base_url = normalize_bridge_base_url(
        bridge_url if bridge_url is not None else os.getenv("IRHCF_WORKFLOW_BRIDGE_URL", "")
    )
    token = bridge_token if bridge_token is not None else os.getenv("IRHCF_WORKFLOW_BRIDGE_TOKEN", "")
    if not token or len(token) < 32:
        raise ValueError("IRHCF_WORKFLOW_BRIDGE_TOKEN must be configured as a high-entropy secret.")

    timeout_seconds = poll_timeout_seconds
    if timeout_seconds is None:
        timeout_seconds = int(os.getenv("IRHCF_WORKFLOW_POLL_TIMEOUT_SECONDS", "900"))
    timeout_seconds = max(30, min(int(timeout_seconds), 1200))
    task_text = build_task_text(request)

    created = _json_request(
        base_url + "/v1/tasks",
        token,
        "POST",
        {
            "requestId": request_id,
            "userId": user_id,
            "task": task_text,
            "sessionId": request.get("sessionId"),
        },
        request_timeout_seconds,
    )
    task_id = created.get("taskId")
    if not isinstance(task_id, (str, int)) or not str(task_id).isdigit():
        raise RuntimeError("IRHCF bridge did not return a valid task ID.")

    poll_url = (
        base_url + "/v1/tasks/" + str(task_id)
        + "?userId=" + urllib.parse.quote(user_id, safe="")
    )
    deadline = time.monotonic() + timeout_seconds
    delay = max(0.25, min(float(initial_poll_seconds), 15.0))
    last_state = "UNKNOWN"

    while time.monotonic() < deadline:
        status_result = _json_request(
            poll_url, token, "GET", None, request_timeout_seconds
        )
        task = status_result.get("task")
        if not isinstance(task, dict) or str(task.get("taskId")) != str(task_id):
            raise RuntimeError("IRHCF bridge returned a mismatched task identity.")

        state = str(task.get("status") or "").upper()
        last_state = state
        verification = task.get("verification") or {}
        if state == "COMPLETED":
            coverage = verification.get("requirementCoverage") or {}
            if verification.get("verified") is not True or coverage.get("verified") is not True:
                raise RuntimeError("Task Engine reported COMPLETED without complete persisted verification evidence.")
            return {
                "success": True,
                "taskId": task_id,
                "status": state,
                "progress": 100,
                "progressMessage": task.get("progressMessage"),
                "verification": verification,
            }
        if state in _TERMINAL_FAILURE_STATES:
            raise RuntimeError(f"IRHCF task ended in terminal state {state}.")
        if state not in _ACTIVE_STATES:
            raise RuntimeError("IRHCF Task Engine returned an unknown lifecycle state.")

        time.sleep(min(delay, max(0.0, deadline - time.monotonic())))
        delay = min(15.0, delay * 1.7)

    raise TimeoutError(
        f"IRHCF task {task_id} is still {last_state}; retry this workflow with the same requestId to resume polling safely."
    )
