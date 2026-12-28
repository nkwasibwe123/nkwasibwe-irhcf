from types import SimpleNamespace
import sys
import asyncio
import hashlib
import hmac
import json

import pytest
from fastapi.testclient import TestClient

import main


class FakeSandboxClient:
    def __init__(self, *, exit_code=0, output=(), emit_exit=True, cleanup_fails=False):
        self.exit_code = exit_code
        self.output = output
        self.emit_exit = emit_exit
        self.cleanup_fails = cleanup_fails
        self.calls = []
        self.sandbox = SimpleNamespace(id="sandbox-test-1")

    async def list_groups(self):
        self.calls.append(("list_groups",))
        return SimpleNamespace(groups=[])

    async def create(self, **kwargs):
        self.calls.append(("create", kwargs))
        return self.sandbox

    async def wait_until_running(self, sandbox_id, **kwargs):
        self.calls.append(("wait", sandbox_id, kwargs))

    async def copy_to(self, sandbox_id, local_path, remote_path):
        self.calls.append(("copy_to", sandbox_id, remote_path))

    async def exec(self, sandbox_id, command):
        self.calls.append(("exec", sandbox_id, command))
        for stream, data in self.output:
            yield SimpleNamespace(stream=stream, data=data)
        if self.emit_exit:
            yield SimpleNamespace(exit_code=self.exit_code)

    async def terminate(self, sandbox_id):
        self.calls.append(("terminate", sandbox_id))
        if self.cleanup_fails:
            raise RuntimeError("termination unconfirmed")


@pytest.fixture(autouse=True)
def configured_environment(monkeypatch):
    monkeypatch.setattr(main, "_EXECUTION_VERIFIED", False)
    main._SEEN_REQUEST_IDS.clear()
    monkeypatch.setenv("IRHCF_SANDBOX_RUNNER_TOKEN", "test-runner-token")
    monkeypatch.setenv("RENDER_API_KEY", "test-render-api-key")
    monkeypatch.setenv("RENDER_WORKSPACE_ID", "test-workspace")
    monkeypatch.setenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "true")
    monkeypatch.setenv("IRHCF_SANDBOX_ZERO_COST_CONFIRMED", "true")
    monkeypatch.setenv("IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET", "test-attestation-secret-with-at-least-32-characters")


def request_body(**overrides):
    body = {
        "protocolVersion": 2,
        "requestId": "123e4567-e89b-42d3-a456-426614174000",
        "command": "node --test",
        "timeoutMs": 30000,
        "files": [{"name": "index.test.js", "content": "require('node:test');"}],
    }
    body.update(overrides)
    return body


def test_render_sdk_client_is_reused_across_health_and_execution_calls(monkeypatch):
    created = []
    class FakeRenderAsync:
        def __init__(self):
            created.append(True)
            self.sandboxes = object()
    monkeypatch.setitem(sys.modules, "render", SimpleNamespace(RenderAsync=FakeRenderAsync))
    monkeypatch.setattr(main, "_RENDER_CLIENT", None)
    first = main._get_sandboxes()
    second = main._get_sandboxes()
    assert first is second
    assert len(created) == 1

def test_health_checks_render_sandbox_api(monkeypatch):
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).get("/health")
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["runner"] == "irhcf-sandbox-runner"
    assert response.json()["ready"] is False
    assert response.json()["controlPlaneReady"] is True
    assert response.json()["executionVerified"] is False
    assert response.json()["executionEnabled"] is True
    assert "not yet been verified" in response.json()["reason"]
    assert response.json()["attestationProtocol"] == "hmac-sha256-v2"
    assert client.calls == [("list_groups",)]


def test_health_is_not_ready_when_attestation_secret_is_missing(monkeypatch):
    monkeypatch.delenv("IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET")
    monkeypatch.setattr(main, "_get_sandboxes", lambda: (_ for _ in ()).throw(AssertionError("must not contact Render")))
    response = TestClient(main.app).get("/health")
    assert response.status_code == 200
    assert response.json()["ready"] is False
    assert response.json()["executionEnabled"] is True
    assert response.json()["reason"] == "Render Sandboxes API is not ready."


def test_health_fails_closed_when_render_credentials_missing(monkeypatch):
    monkeypatch.delenv("RENDER_API_KEY")
    response = TestClient(main.app).get("/health")
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["ready"] is False
    assert response.json()["executionEnabled"] is True


def test_health_is_not_ready_when_zero_spend_policy_disables_execution(monkeypatch):
    monkeypatch.setenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "false")
    monkeypatch.setattr(main, "_get_sandboxes", lambda: (_ for _ in ()).throw(AssertionError("must not contact Render")))
    response = TestClient(main.app).get("/health")
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["ready"] is False
    assert response.json()["controlPlaneReady"] is False
    assert response.json()["executionVerified"] is False
    assert response.json()["executionEnabled"] is False
    assert response.json()["attestationProtocol"] == "hmac-sha256-v2"
    assert "zero-spend" in response.json()["reason"]


def test_execute_is_rejected_before_microvm_creation_when_zero_spend(monkeypatch):
    monkeypatch.setenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "false")
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 403
    assert "zero-spend" in response.json()["detail"]
    assert client.calls == []


def test_successful_microvm_execution_promotes_health_to_execution_verified(monkeypatch):
    client = FakeSandboxClient(exit_code=0)
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 200
    assert response.json()["passed"] is True
    create_call = next(call for call in client.calls if call[0] == "create")
    assert create_call[1]["timeout_seconds"] == 210
    assert create_call[1]["env"] == {}
    assert create_call[1]["network_policy"].type == "deny-all"
    exec_call = next(call for call in client.calls if call[0] == "exec")
    assert "timeout -s KILL" in exec_call[2]
    assert "< /dev/null" in exec_call[2]
    health = TestClient(main.app).get("/health")
    assert health.status_code == 200
    assert health.json()["controlPlaneReady"] is True
    assert health.json()["executionVerified"] is True
    assert health.json()["ready"] is True


def test_duplicate_request_id_is_rejected_without_creating_a_second_microvm(monkeypatch):
    client = FakeSandboxClient(exit_code=0)
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    first = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert first.status_code == 200
    second = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert second.status_code == 409
    assert "Duplicate request ID" in second.json()["detail"]
    assert len([call for call in client.calls if call[0] == "create"]) == 1

def test_execute_requires_bearer_token():
    response = TestClient(main.app).post("/v1/execute", json=request_body())
    assert response.status_code == 401


def test_unauthorized_request_is_rejected_before_body_is_buffered():
    async def run():
        received = False
        sent = []

        async def app(scope, receive, send):
            raise AssertionError("Unauthenticated request must not reach FastAPI.")

        async def receive():
            nonlocal received
            received = True
            return {"type": "http.request", "body": b"x" * 1000, "more_body": False}

        async def send(message):
            sent.append(message)

        middleware = main.RequestBodyLimitMiddleware(app)
        await middleware(
            {"type": "http", "path": "/v1/execute", "method": "POST",
             "headers": [(b"authorization", b"Bearer wrong-token")]},
            receive, send,
        )
        assert received is False
        assert sent[0]["status"] == 401

    asyncio.run(run())


def test_accepts_safe_nested_source_and_test_paths(monkeypatch):
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    body = request_body(files=[
        {"name": "backend/core/engine.js", "content": "module.exports = 1;"},
        {"name": "backend/core/engine.test.js", "content": "require('node:test');"},
    ])
    response = TestClient(main.app).post(
        "/v1/execute", json=body,
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 200
    assert response.json()["passed"] is True
    assert response.json()["isolation"] == "microvm"
    assert response.json()["attestation"]
    assert client.calls[-1] == ("terminate", "sandbox-test-1")


def test_rejects_nested_traversal_and_sensitive_paths_before_creating_sandbox(monkeypatch):
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    for name in ["backend/../escape.js", "backend/.env", "backend/node_modules/pkg.js", "backend/.git/config"]:
        response = TestClient(main.app).post(
            "/v1/execute", json=request_body(files=[{"name": name, "content": "bad"}]),
            headers={"Authorization": "Bearer test-runner-token"},
        )
        assert response.status_code == 422
    assert client.calls == []


def test_rejects_unsafe_filename_before_creating_sandbox(monkeypatch):
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    body = request_body(files=[{"name": "../escape.js", "content": "bad"}])
    response = TestClient(main.app).post(
        "/v1/execute", json=body,
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 422
    assert client.calls == []


def test_rejects_unapproved_command_before_creating_sandbox(monkeypatch):
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    body = request_body(command="bash -c 'cat /etc/passwd'")
    response = TestClient(main.app).post(
        "/v1/execute", json=body,
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 422
    assert client.calls == []


def test_executes_only_in_fresh_deny_all_microvm_and_cleans_up(monkeypatch):
    client = FakeSandboxClient(output=[("stdout", "all tests passed\n")])
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 200
    result = response.json()
    assert result["passed"] is True
    assert result["exitCode"] == 0
    assert result["isolation"] == "microvm"
    assert result["runnerId"] == "sandbox-test-1"
    assert result["requestId"] == "123e4567-e89b-42d3-a456-426614174000"
    exec_call = next(call for call in client.calls if call[0] == "exec")
    assert exec_call[2] == "timeout -s KILL 30s sh -lc 'cd /workspace && node --test' < /dev/null"
    create_call = next(call for call in client.calls if call[0] == "create")
    assert isinstance(create_call[1]["network_policy"], main.NetworkPolicy)
    assert create_call[1]["network_policy"].type == "deny-all"
    assert not any("test-render-api-key" in str(call) for call in client.calls)
    assert client.calls[-1] == ("terminate", "sandbox-test-1")


def test_successful_and_failed_execution_results_are_hmac_attested(monkeypatch):
    client = FakeSandboxClient(exit_code=2, output=[("stderr", "test failed")])
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 200
    result = response.json()
    assert result["attestation"]
    payload = main._attestation_payload(result)
    canonical = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    expected = hmac.new(
        b"test-attestation-secret-with-at-least-32-characters",
        canonical.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    assert hmac.compare_digest(result["attestation"], expected)


def test_nonzero_exit_is_not_reported_as_pass(monkeypatch):
    client = FakeSandboxClient(exit_code=2, output=[("stderr", "test failed")])
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 200
    assert response.json()["passed"] is False
    assert response.json()["exitCode"] == 2
    assert client.calls[-1] == ("terminate", "sandbox-test-1")


def test_duplicate_files_are_rejected(monkeypatch):
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    body = request_body(files=[
        {"name": "index.test.js", "content": "one"},
        {"name": "index.test.js", "content": "two"},
    ])
    response = TestClient(main.app).post(
        "/v1/execute", json=body,
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 422
    assert client.calls == []


def test_output_limit_stops_execution_and_still_terminates(monkeypatch):
    client = FakeSandboxClient(output=[("stdout", "x" * (main.MAX_OUTPUT_BYTES + 1))])
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 503
    assert client.calls[-1] == ("terminate", "sandbox-test-1")


def test_request_id_is_required_and_validated_before_sandbox_creation(monkeypatch):
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    for request_id in ["", "not-a-uuid", "123e4567-e89b-42d3-a456-426614174001"]:
        body = request_body(requestId=request_id)
        response = TestClient(main.app).post(
            "/v1/execute", json=body,
            headers={"Authorization": "Bearer test-runner-token"},
        )
        if request_id == "123e4567-e89b-42d3-a456-426614174001":
            assert response.status_code == 200
            assert response.json()["requestId"] == request_id
        else:
            assert response.status_code == 422
    assert len([call for call in client.calls if call[0] == "create"]) == 1


def test_unknown_request_and_candidate_file_fields_are_rejected(monkeypatch):
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    extra_request = request_body(unexpected="must be rejected")
    response = TestClient(main.app).post(
        "/v1/execute", json=extra_request,
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 422
    extra_file = request_body(files=[{"name": "index.test.js", "content": "ok", "env": {"SECRET": "x"}}])
    response = TestClient(main.app).post(
        "/v1/execute", json=extra_file,
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 422
    assert client.calls == []


def test_protocol_version_is_enforced():
    body = request_body(protocolVersion=99)
    response = TestClient(main.app).post(
        "/v1/execute", json=body,
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 422


def test_missing_exit_event_is_not_reported_as_success(monkeypatch):
    client = FakeSandboxClient(emit_exit=False)
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 200
    assert response.json()["passed"] is False
    assert response.json()["exitCode"] is None
    assert client.calls[-1] == ("terminate", "sandbox-test-1")


def test_cleanup_failure_never_returns_a_passing_result(monkeypatch):
    client = FakeSandboxClient(cleanup_fails=True)
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 503
    assert client.calls[-1] == ("terminate", "sandbox-test-1")


def test_raw_request_body_limit_runs_before_json_parsing():
    response = TestClient(main.app).post(
        "/v1/execute",
        content=b"x" * (main.MAX_REQUEST_BYTES + 1),
        headers={
            "Authorization": "Bearer test-runner-token",
            "Content-Type": "application/json",
        },
    )
    assert response.status_code == 413


def test_execution_enabled_requires_explicit_zero_cost_confirmation(monkeypatch):
    monkeypatch.setenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "true")
    monkeypatch.setenv("IRHCF_SANDBOX_ZERO_COST_CONFIRMED", "false")
    assert main._execution_enabled() is False
    monkeypatch.setenv("IRHCF_SANDBOX_ZERO_COST_CONFIRMED", "true")
    assert main._execution_enabled() is True
