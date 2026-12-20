"""Durable Render Workflow orchestration for the IRHCF Task Engine.

The authenticated launcher supplies the account identity. This flow submits
once through the private bridge, resumes safely across persisted polling steps,
and only reports success after complete persisted requirement verification.
Project execution remains owned by the IRHCF Task Engine.
"""
from __future__ import annotations

import os
from typing import Any

from render import FlowContext, TaskContext, Workflows

from bridge_client import (
    build_task_text,
    fetch_task_status_from_environment,
    submit_task_from_environment,
)

app = Workflows()

STAGES = (
    "understand",
    "plan",
    "execute",
    "test",
    "repair",
    "verify",
    "deliver",
)


def validate_request(request: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(request, dict):
        raise ValueError("request must be a JSON object")

    request_id = request.get("requestId")
    description = request.get("description")
    requirements = request.get("requirements")

    if not isinstance(request_id, str) or not request_id.strip():
        raise ValueError("requestId is required")
    if not isinstance(description, str) or not description.strip():
        raise ValueError("description is required")
    if not isinstance(requirements, list) or not requirements:
        raise ValueError("requirements must be a non-empty list")

    normalized: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in requirements:
        if not isinstance(item, dict):
            raise ValueError("each requirement must be an object")
        requirement_id = item.get("id")
        text = item.get("text")
        if not isinstance(requirement_id, str) or not requirement_id.strip():
            raise ValueError("every requirement needs a non-empty id")
        if requirement_id in seen:
            raise ValueError(f"duplicate requirement id: {requirement_id}")
        if not isinstance(text, str) or not text.strip():
            raise ValueError(f"requirement {requirement_id} needs text")
        seen.add(requirement_id)
        normalized.append({"id": requirement_id, "text": text.strip()})

    return {
        "requestId": request_id.strip(),
        "description": description.strip(),
        "requirements": normalized,
    }


@app.flow(timeout_seconds=3600)
async def execute_project_with_irhcf(ctx: FlowContext, request: dict[str, Any]) -> dict[str, Any]:
    """Submit once, then suspend between short, replay-safe status checks."""
    clean = validate_request(request)
    user_id = request.get("userId")
    if not isinstance(user_id, str) or not user_id.strip():
        raise ValueError("userId is required for account-scoped Task Engine execution")
    session_id = request.get("sessionId")
    if session_id is not None and not isinstance(session_id, str):
        raise ValueError("sessionId must be a string when supplied")

    task_text = build_task_text(clean)
    submitted = await ctx.step(
        "submit_irhcf_task",
        submit_task_from_environment,
        clean["requestId"],
        user_id.strip(),
        task_text,
        session_id.strip() if session_id else None,
    )
    task_id = int(submitted["taskId"])

    poll_timeout = max(
        30,
        min(int(os.getenv("IRHCF_WORKFLOW_POLL_TIMEOUT_SECONDS", "900")), 1200),
    )
    elapsed_sleep = 0
    poll_index = 0

    while True:
        task = await ctx.step(
            f"poll_irhcf_task_{poll_index:04d}",
            fetch_task_status_from_environment,
            task_id,
            user_id.strip(),
        )
        state = str(task.get("status") or "").upper()
        verification = task.get("verification") or {}

        if state == "COMPLETED":
            coverage = verification.get("requirementCoverage") or {}
            if verification.get("verified") is not True or coverage.get("verified") is not True:
                raise RuntimeError(
                    "Task Engine reported COMPLETED without complete persisted verification evidence."
                )
            return {
                "success": True,
                "taskId": task_id,
                "status": state,
                "progress": 100,
                "progressMessage": task.get("progressMessage"),
                "verification": verification,
            }

        if state in {"FAILED", "CANCELLED"}:
            raise RuntimeError(f"IRHCF task ended in terminal state {state}.")
        if state not in {
            "PLANNED", "RUNNING", "PAUSED", "WAITING_FOR_TOOL",
            "WAITING_FOR_USER", "REPAIRING", "VERIFYING",
        }:
            raise RuntimeError("IRHCF Task Engine returned an unknown lifecycle state.")

        delay_seconds = min(10 * (2 ** min(poll_index, 2)), 30)
        if elapsed_sleep + delay_seconds > poll_timeout:
            break
        await ctx.sleep(f"{delay_seconds}s")
        elapsed_sleep += delay_seconds
        poll_index += 1

    raise TimeoutError(
        f"IRHCF task {task_id} is still running or waiting; retry with the same requestId to resume safely."
    )

@app.task
def prepare_project_run(_ctx: TaskContext, request: dict[str, Any]) -> dict[str, Any]:
    """Validate the request and return a machine-readable plan for IRHCF."""
    clean = validate_request(request)
    return {
        "requestId": clean["requestId"],
        "status": "plan_prepared",
        "stages": list(STAGES),
        "requirements": clean["requirements"],
        "executionOwner": "Nkwasibwe IRHCF Task Engine",
        "executionStarted": False,
        "completionAllowed": False,
        "nextAction": "Submit this validated plan to the authenticated IRHCF Task Engine.",
        "note": (
            "Render Workflow orchestration is not yet connected to the production "
            "executor. No code execution or deployment was performed."
        ),
    }


if __name__ == "__main__":
    app.start()
