"""IRHCF disposable Render Sandbox execution gateway.

This service is a broker only. Untrusted candidate code runs in a fresh Render
Sandbox microVM with deny-all egress; the broker never executes candidate code
on its own host and never forwards its credentials into the guest.
"""
from __future__ import annotations

import asyncio
from collections import OrderedDict
import hmac
import json
import hashlib
import logging
import os
import re
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from render.sandbox import NetworkPolicy

logging.basicConfig(level=logging.INFO)
LOGGER = logging.getLogger("irhcf-sandbox-runner")

RUNNER_ID = "irhcf-sandbox-runner"
PROTOCOL_VERSION = 2
MAX_FILES = 100
MAX_FILE_BYTES = 500_000
MAX_TOTAL_FILE_BYTES = 5_000_000
MAX_OUTPUT_BYTES = 1_000_000
MAX_TIMEOUT_MS = 120_000
SAFE_FILENAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
SENSITIVE_PATH_PARTS = frozenset({"node_modules", ".git", ".env", ".secrets", "secrets", "credentials", "private", "coverage", "dist", "build"})
ALLOWED_COMMANDS = frozenset({
    "node --test",
    "python -m unittest",
})


class CandidateFile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=240)
    content: str = Field(max_length=MAX_FILE_BYTES)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        parts = value.split("/")
        if (
            not value
            or "\\" in value
            or any(not part or part in {".", ".."} or part.startswith(".") or not SAFE_FILENAME.fullmatch(part) for part in parts)
            or any(part.lower() in SENSITIVE_PATH_PARTS for part in parts)
            or re.search(r"(^|/)(id_rsa|[^/]+\.(pem|key|p12|pfx))$", value, re.IGNORECASE)
        ):
            raise ValueError("Unsafe candidate filename.")
        return value

    @field_validator("content")
    @classmethod
    def validate_content(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("Candidate content contains a null byte.")
        return value


class ExecuteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    protocolVersion: int
    requestId: str = Field(min_length=36, max_length=36)
    command: str = Field(min_length=1, max_length=100)
    entry: str | None = Field(default=None, max_length=240)
    timeoutMs: int = Field(default=30_000, ge=1_000, le=MAX_TIMEOUT_MS)
    files: list[CandidateFile] = Field(min_length=1, max_length=MAX_FILES)

    @model_validator(mode="after")
    def validate_request(self):
        if self.protocolVersion != PROTOCOL_VERSION:
            raise ValueError("Unsupported runner protocol version.")
        try:
            uuid.UUID(self.requestId)
        except (ValueError, TypeError, AttributeError) as error:
            raise ValueError("A valid request ID is required.") from error
        if self.command not in ALLOWED_COMMANDS:
            raise ValueError("Command is not in the runner allowlist.")
        names = [item.name for item in self.files]
        if len(names) != len(set(names)):
            raise ValueError("Duplicate candidate filenames are not allowed.")
        total = sum(len(item.content.encode("utf-8")) for item in self.files)
        if total > MAX_TOTAL_FILE_BYTES:
            raise ValueError("Candidate source exceeds the total byte limit.")
        if self.entry and self.entry not in names:
            raise ValueError("Entry file must refer to an uploaded candidate file.")
        return self



MAX_REQUEST_BYTES = MAX_TOTAL_FILE_BYTES + 512_000


class RequestBodyLimitMiddleware:
    """Bound raw ASGI request bytes before JSON/Pydantic parsing."""

    def __init__(self, application):
        self.application = application

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or scope.get("path") != "/v1/execute":
            await self.application(scope, receive, send)
            return

        headers = dict(scope.get("headers") or [])
        if scope.get("path") == "/v1/execute" and scope.get("method") == "POST":
            # Authenticate before buffering or parsing an attacker-controlled request body.
            expected = os.getenv("IRHCF_SANDBOX_RUNNER_TOKEN", "").strip().encode("utf-8")
            authorization = headers.get(b"authorization", b"")
            supplied = authorization[7:].strip() if authorization.startswith(b"Bearer ") else b""
            if not expected or not supplied or not hmac.compare_digest(supplied, expected):
                body = b'{"detail":"Unauthorized runner request."}'
                await send({
                    "type": "http.response.start",
                    "status": 401,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
                })
                await send({"type": "http.response.body", "body": body})
                return

        raw_length = headers.get(b"content-length")
        if raw_length:
            try:
                if int(raw_length) > MAX_REQUEST_BYTES:
                    await self._too_large(send)
                    return
            except ValueError:
                await self._too_large(send)
                return

        chunks = bytearray()
        more_body = True
        while more_body:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunks.extend(message.get("body", b""))
            if len(chunks) > MAX_REQUEST_BYTES:
                await self._too_large(send)
                return
            more_body = message.get("more_body", False)

        delivered = False

        async def replay_receive():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": bytes(chunks), "more_body": False}
            return {"type": "http.disconnect"}

        await self.application(scope, replay_receive, send)

    @staticmethod
    async def _too_large(send):
        body = b'{"detail":"Request body exceeds the configured limit."}'
        await send({
            "type": "http.response.start",
            "status": 413,
            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
        })
        await send({"type": "http.response.body", "body": body})


app = FastAPI(title="Nkwasibwe IRHCF Isolated Sandbox Runner", version="1.0.0")
app.add_middleware(RequestBodyLimitMiddleware)
_EXECUTION_SEMAPHORE = asyncio.Semaphore(1)
_EXECUTION_VERIFIED = False
_RENDER_CLIENT = None
_REQUEST_ID_LOCK = asyncio.Lock()
_SEEN_REQUEST_IDS: OrderedDict[str, float] = OrderedDict()
MAX_SEEN_REQUEST_IDS = 10_000


def _execution_enabled() -> bool:
    explicitly_enabled = os.getenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "false").strip().lower() in {"1", "true", "yes", "on"}
    zero_cost_confirmed = os.getenv("IRHCF_SANDBOX_ZERO_COST_CONFIRMED", "false").strip().lower() == "true"
    # A free broker plan does not make Render microVM execution free.
    return explicitly_enabled and zero_cost_confirmed


def _clean_attestation_text(value: Any, limit: int) -> str:
    return str(value if value is not None else "").replace("\x00", "").strip()[:limit]


def _attestation_payload(result: dict[str, Any]) -> dict[str, Any]:
    isolation = result.get("isolation")
    runner_id = _clean_attestation_text(result.get("runnerId"), 200) or None
    duration = result.get("durationMs")
    return {
        "protocolVersion": PROTOCOL_VERSION,
        "requestId": _clean_attestation_text(result.get("requestId"), 36),
        "passed": result.get("passed"),
        "exitCode": result.get("exitCode"),
        "stdout": _clean_attestation_text(result.get("stdout"), 20_000),
        "stderr": _clean_attestation_text(result.get("stderr"), 20_000),
        "durationMs": max(0, duration) if isinstance(duration, (int, float)) and not isinstance(duration, bool) else None,
        "timedOut": result.get("timedOut") is True,
        "isolation": isolation if isolation in {"microvm", "hardened_container"} else "unverified",
        "runnerId": runner_id,
    }


def _attestation_secret() -> str:
    secret = os.getenv("IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET", "").strip()
    if len(secret) < 32:
        raise RuntimeError("A separate 32-character sandbox attestation secret is required.")
    return secret


def _sign_result(result: dict[str, Any]) -> dict[str, Any]:
    secret = _attestation_secret()
    payload = _attestation_payload(result)
    canonical = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    signature = hmac.new(secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()
    return {**result, "attestation": signature}


def _required_environment() -> tuple[str, str, str]:
    token = os.getenv("IRHCF_SANDBOX_RUNNER_TOKEN", "").strip()
    api_key = os.getenv("RENDER_API_KEY", "").strip()
    workspace_id = os.getenv("RENDER_WORKSPACE_ID", "").strip()
    if not token or not api_key or not workspace_id:
        raise RuntimeError("Runner token, Render API key, and Render workspace ID are required.")
    return token, api_key, workspace_id


def _get_sandboxes():
    global _RENDER_CLIENT
    _required_environment()
    if _RENDER_CLIENT is None:
        from render import RenderAsync
        _RENDER_CLIENT = RenderAsync()
    return _RENDER_CLIENT.sandboxes


def _authorize(authorization: str | None) -> None:
    expected, _, _ = _required_environment()
    supplied = ""
    if authorization and authorization.startswith("Bearer "):
        supplied = authorization[7:].strip()
    if not supplied or not hmac.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail="Unauthorized runner request.")


def _event_output(event: Any) -> tuple[str, str] | None:
    if hasattr(event, "stream") and hasattr(event, "data"):
        stream = "stderr" if str(event.stream).lower() == "stderr" else "stdout"
        return stream, str(event.data)
    return None


async def _terminate(sandboxes: Any, sandbox_id: str) -> None:
    await asyncio.wait_for(sandboxes.terminate(sandbox_id), timeout=15)


async def _claim_request_id(request_id: str) -> bool:
    """Reject duplicate dispatches within this broker process.

    This bounded in-memory replay guard complements request-bound signatures;
    it is not a durable idempotency store across process restarts.
    """
    async with _REQUEST_ID_LOCK:
        if request_id in _SEEN_REQUEST_IDS:
            return False
        _SEEN_REQUEST_IDS[request_id] = time.monotonic()
        while len(_SEEN_REQUEST_IDS) > MAX_SEEN_REQUEST_IDS:
            _SEEN_REQUEST_IDS.popitem(last=False)
        return True

async def _run_request(payload: ExecuteRequest, sandboxes: Any) -> dict[str, Any]:
    timeout_seconds = min(300, max(210, (payload.timeoutMs + 999) // 1000 + 180))
    sandbox = await sandboxes.create(
        timeout_seconds=timeout_seconds,
        network_policy=NetworkPolicy(type="deny-all"),
        # Never inherit or forward broker environment variables into untrusted code.
        env={},
    )
    sandbox_id = str(getattr(sandbox, "id", "") or "")
    if not sandbox_id:
        raise RuntimeError("Render did not return a sandbox ID.")
    started = time.monotonic()
    stdout_parts: list[str] = []
    stderr_parts: list[str] = []
    output_bytes = 0
    exit_code: int | None = None
    primary_error: BaseException | None = None
    try:
        await asyncio.wait_for(
            sandboxes.wait_until_running(sandbox_id, timeout_seconds=120),
            timeout=125,
        )
        with tempfile.TemporaryDirectory(prefix="irhcf-candidate-") as directory:
            root = Path(directory).resolve()
            for candidate in payload.files:
                destination = (root / candidate.name).resolve()
                try:
                    destination.relative_to(root)
                except ValueError as error:
                    raise ValueError("Candidate path escaped the temporary workspace.") from error
                if destination == root:
                    raise ValueError("Candidate path must name a file.")
                destination.parent.mkdir(parents=True, exist_ok=True)
                with destination.open("x", encoding="utf-8", newline="") as handle:
                    handle.write(candidate.content)
            await sandboxes.copy_to(sandbox_id, str(root), "/workspace")

        guest_command = (
            f"timeout -s KILL {max(1, payload.timeoutMs // 1000)}s "
            f"sh -lc 'cd /workspace && {payload.command}' < /dev/null"
        )

        async def consume_events():
            nonlocal exit_code, output_bytes
            async for event in sandboxes.exec(sandbox_id, guest_command):
                output = _event_output(event)
                if output is not None:
                    stream, data = output
                    output_bytes += len(data.encode("utf-8"))
                    if output_bytes > MAX_OUTPUT_BYTES:
                        raise RuntimeError("Sandbox output exceeded the configured byte limit.")
                    (stderr_parts if stream == "stderr" else stdout_parts).append(data)
                elif hasattr(event, "exit_code"):
                    exit_code = int(event.exit_code)

        await asyncio.wait_for(consume_events(), timeout=payload.timeoutMs / 1000 + 20)
        guest_timed_out = exit_code in {124, 137}
        return {
            "protocolVersion": PROTOCOL_VERSION,
            "requestId": payload.requestId,
            "passed": exit_code == 0 and not guest_timed_out,
            "exitCode": exit_code,
            "stdout": "".join(stdout_parts)[-200_000:],
            "stderr": "".join(stderr_parts)[-200_000:],
            "durationMs": round((time.monotonic() - started) * 1000),
            "timedOut": guest_timed_out,
            "isolation": "microvm",
            "runnerId": sandbox_id,
        }
    except asyncio.TimeoutError as error:
        primary_error = error
        raise TimeoutError("Sandbox execution exceeded its hard deadline.") from error
    except BaseException as error:
        primary_error = error
        raise
    finally:
        try:
            await _terminate(sandboxes, sandbox_id)
        except Exception as cleanup_error:
            LOGGER.error(
                "Sandbox cleanup unconfirmed sandbox_id=%s error=%s",
                sandbox_id,
                str(cleanup_error)[:300],
            )
            if primary_error is None:
                raise RuntimeError(
                    "Sandbox execution finished but microVM termination could not be confirmed."
                ) from cleanup_error


@app.get("/health")
async def health():
    # Render's health check is a liveness probe. Keep the broker live even
    # while billable microVM execution is deliberately disabled.
    if not _execution_enabled():
        return {
            "ok": True, "ready": False, "controlPlaneReady": False,
            "executionVerified": False, "executionEnabled": False,
            "runner": RUNNER_ID, "protocolVersion": PROTOCOL_VERSION,
            "attestationProtocol": "hmac-sha256-v2",
            "reason": "Sandbox execution is disabled by the zero-spend budget policy.",
        }
    try:
        _required_environment()
        _attestation_secret()
        sandboxes = _get_sandboxes()
        await asyncio.wait_for(sandboxes.list_groups(), timeout=8)
        return {
            "ok": True, "ready": _EXECUTION_VERIFIED, "controlPlaneReady": True,
            "executionVerified": _EXECUTION_VERIFIED, "executionEnabled": True,
            "runner": RUNNER_ID, "protocolVersion": PROTOCOL_VERSION,
            "attestationProtocol": "hmac-sha256-v2",
            "reason": None if _EXECUTION_VERIFIED else "Provider control plane is reachable; a completed disposable microVM execution has not yet been verified.",
        }
    except Exception as error:
        LOGGER.warning("Sandbox runner not ready: %s", str(error)[:300])
        return {
            "ok": True, "ready": False, "controlPlaneReady": False,
            "executionVerified": False, "executionEnabled": True,
            "runner": RUNNER_ID, "protocolVersion": PROTOCOL_VERSION,
            "attestationProtocol": "hmac-sha256-v2",
            "reason": "Render Sandboxes API is not ready.",
        }


@app.post("/v1/execute")
async def execute(payload: ExecuteRequest, authorization: str | None = Header(default=None)):
    _authorize(authorization)
    if not _execution_enabled():
        raise HTTPException(status_code=403, detail="Sandbox execution is disabled by the zero-spend budget policy.")
    try:
        await asyncio.wait_for(_EXECUTION_SEMAPHORE.acquire(), timeout=2)
    except asyncio.TimeoutError as error:
        raise HTTPException(
            status_code=429,
            detail="Sandbox runner is at its bounded concurrency limit.",
            headers={"Retry-After": "2"},
        ) from error
    try:
        # Fail fast on missing provider credentials or signing material before claiming the ID.
        sandboxes = _get_sandboxes()
        _attestation_secret()
        if not await _claim_request_id(payload.requestId):
            raise HTTPException(status_code=409, detail="Duplicate request ID; refusing to execute the same job twice.")
        result = await _run_request(payload, sandboxes)
        global _EXECUTION_VERIFIED
        if result.get("isolation") == "microvm" and result.get("runnerId") and isinstance(result.get("exitCode"), int):
            _EXECUTION_VERIFIED = True
        return _sign_result(result)
    except HTTPException:
        raise
    except TimeoutError as error:
        raise HTTPException(status_code=504, detail=str(error)) from error
    except Exception as error:
        LOGGER.exception("Isolated execution failed.")
        raise HTTPException(status_code=503, detail="Isolated sandbox execution failed.") from error
    finally:
        _EXECUTION_SEMAPHORE.release()
