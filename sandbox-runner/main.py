"""IRHCF disposable Render Sandbox execution gateway.

This service is a broker only. Untrusted candidate code runs in a fresh Render
Sandbox microVM with deny-all egress; the broker never executes candidate code
on its own host and never forwards its credentials into the guest.
"""
from __future__ import annotations

import asyncio
import hmac
import json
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
ATTESTATION_PROTOCOL = "hmac-sha256-v2"
MAX_FILES = 100
MAX_FILE_BYTES = 500_000
MAX_TOTAL_FILE_BYTES = 5_000_000
MAX_OUTPUT_BYTES = 1_000_000
MAX_TIMEOUT_MS = 120_000
SAFE_FILENAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
ALLOWED_COMMANDS = frozenset({
    "node --test",
    "npm test",
    "npm run build",
    "python -m pytest",
    "python -m unittest",
})


class CandidateFile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=100)
    content: str = Field(max_length=MAX_FILE_BYTES)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        if not SAFE_FILENAME.fullmatch(value) or value.startswith(".") or value in {".", ".."}:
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
    entry: str | None = Field(default=None, max_length=100)
    timeoutMs: int = Field(default=30_000, ge=1_000, le=MAX_TIMEOUT_MS)
    files: list[CandidateFile] = Field(min_length=1, max_length=MAX_FILES)

    @model_validator(mode="after")
    def validate_request(self):
        try:
            if str(uuid.UUID(self.requestId)) != self.requestId.lower():
                raise ValueError("Invalid request ID.")
        except (ValueError, AttributeError) as error:
            raise ValueError("Request ID must be a canonical UUID.") from error
        if self.protocolVersion != PROTOCOL_VERSION:
            raise ValueError("Unsupported runner protocol version.")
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


def _execution_enabled() -> bool:
    # Two independent opt-ins are required. The second is an explicit owner
    # declaration that the provider execution path has been verified as
    # genuinely zero-cost. A free broker plan is not sufficient evidence.
    execution_opt_in = os.getenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "false").strip().lower() in {"1", "true", "yes", "on"}
    zero_cost_confirmed = os.getenv("IRHCF_SANDBOX_ZERO_COST_CONFIRMED", "false").strip().lower() == "true"
    return execution_opt_in and zero_cost_confirmed


def _required_environment() -> tuple[str, str, str]:
    token = os.getenv("IRHCF_SANDBOX_RUNNER_TOKEN", "").strip()
    api_key = os.getenv("RENDER_API_KEY", "").strip()
    workspace_id = os.getenv("RENDER_WORKSPACE_ID", "").strip()
    workspace_id = os.getenv("RENDER_WORKSPACE_ID", "").strip()
    attestation_secret = os.getenv("IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET", "").strip()
    if not token or not api_key or not workspace_id:
        raise RuntimeError("Runner token, Render API key, and Render workspace ID are required.")
    if len(attestation_secret) < 32:
        raise RuntimeError("A separate 32-character runner attestation secret is required.")
    return token, api_key, workspace_id, attestation_secret


def _get_sandboxes():
    _required_environment()
    from render import RenderAsync
    return RenderAsync().sandboxes


def _authorize(authorization: str | None) -> None:
    expected, *_ = _required_environment()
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


def _attested_result(result: dict[str, Any], secret: str) -> dict[str, Any]:
    # Keep key order and normalization byte-for-byte compatible with the Node verifier.
    clean = lambda value, limit: str(value or "").replace("\\x00", "").strip()[:limit]
    attested = {
        "protocolVersion": PROTOCOL_VERSION,
        "requestId": clean(result.get("requestId"), 36),
        "passed": result.get("passed") is True,
        "exitCode": result.get("exitCode"),
        "stdout": clean(result.get("stdout"), 20000),
        "stderr": clean(result.get("stderr"), 20000),
        "durationMs": max(0, int(result.get("durationMs") or 0)),
        "timedOut": result.get("timedOut") is True,
        "isolation": result.get("isolation") if result.get("isolation") in {"microvm", "hardened_container"} else "unverified",
        "runnerId": clean(result.get("runnerId"), 200) or None,
    }
    digest = hmac.new(secret.encode("utf-8"), json.dumps(attested, separators=(",", ":"), ensure_ascii=False).encode("utf-8"), "sha256").hexdigest()
    return {**attested, "attestation": digest}


async def _run_request(payload: ExecuteRequest, sandboxes: Any) -> dict[str, Any]:
    timeout_seconds = min(300, max(60, (payload.timeoutMs + 999) // 1000 + 45))
    sandbox = await sandboxes.create(
        timeout_seconds=timeout_seconds,
        network_policy=NetworkPolicy(type="deny-all"),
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
                if destination.parent != root:
                    raise ValueError("Candidate path escaped the temporary workspace.")
                with destination.open("x", encoding="utf-8", newline="") as handle:
                    handle.write(candidate.content)
            await sandboxes.copy_to(sandbox_id, str(root), "/workspace")

        # Run the allowlisted command through a shell so the workspace change
        # applies to the test/build process, while keeping the command itself
        # constrained by ExecuteRequest validation.
        guest_command = (
            f"timeout -k 2 {max(1, (payload.timeoutMs + 999) // 1000)}s "
            f"sh -lc 'cd /workspace && {payload.command}'"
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
    # Render's health check is a liveness probe: keep the broker process healthy
    # even when billable execution is deliberately disabled or the API is down.
    # Readiness is reported separately in the JSON body for the backend adapter.
    if not _execution_enabled():
        return {
            "ok": True, "ready": False, "executionEnabled": False,
            "runner": RUNNER_ID, "protocolVersion": PROTOCOL_VERSION,
            "controlPlaneReady": False, "executionVerified": False,
            "attestationProtocol": ATTESTATION_PROTOCOL,
            "reason": "Sandbox execution is disabled by the zero-spend budget policy.",
        }
    try:
        _required_environment()
        sandboxes = _get_sandboxes()
        await asyncio.wait_for(sandboxes.list_groups(), timeout=8)
        return {
            "ok": True, "ready": True, "executionEnabled": True,
            "controlPlaneReady": True, "executionVerified": True,
            "attestationProtocol": ATTESTATION_PROTOCOL,
            "runner": RUNNER_ID, "protocolVersion": PROTOCOL_VERSION,
        }
    except Exception as error:
        LOGGER.warning("Sandbox runner not ready: %s", str(error)[:300])
        return {
            "ok": True, "ready": False, "executionEnabled": True,
            "controlPlaneReady": False, "executionVerified": False,
            "attestationProtocol": ATTESTATION_PROTOCOL,
            "runner": RUNNER_ID, "protocolVersion": PROTOCOL_VERSION,
            "reason": "Render Sandboxes API is not ready.",
        }


@app.post("/v1/execute")
async def execute(payload: ExecuteRequest, authorization: str | None = Header(default=None)):
    _authorize(authorization)
    # Zero-RWF policy: execution is opt-in and disabled unless an owner
    # explicitly enables paid microVM usage after approving a budget.
    if os.getenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "false").strip().lower() not in {"1", "true", "yes", "on"}:
        raise HTTPException(
            status_code=503,
            detail="Sandbox execution is disabled by the zero-spend budget policy.",
        )
    try:
        await asyncio.wait_for(_EXECUTION_SEMAPHORE.acquire(), timeout=2)
    except asyncio.TimeoutError as error:
        raise HTTPException(
            status_code=429,
            detail="Sandbox runner is at its bounded concurrency limit.",
            headers={"Retry-After": "2"},
        ) from error
    try:
        result = await _run_request(payload, _get_sandboxes())
        _, _, _, attestation_secret = _required_environment()
        return _attested_result(result, attestation_secret)
    except HTTPException:
        raise
    except TimeoutError as error:
        raise HTTPException(status_code=504, detail=str(error)) from error
    except Exception as error:
        LOGGER.exception("Isolated execution failed.")
        raise HTTPException(status_code=503, detail="Isolated sandbox execution failed.") from error
    finally:
        _EXECUTION_SEMAPHORE.release()
