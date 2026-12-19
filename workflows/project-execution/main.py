"""Local-first Render Workflow prototype for IRHCF project execution.

This workflow prepares a validated execution plan. It deliberately does not
claim to execute project code: the existing IRHCF Task Engine remains the
executor until a tested, authenticated bridge is implemented.
"""
from __future__ import annotations

from typing import Any

from render import TaskContext, Workflows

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
