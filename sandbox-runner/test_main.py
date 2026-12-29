import hashlib
import hmac
import json
from types import SimpleNamespace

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
    monkeypatch.setenv("IRHCF_SANDBOX_RUNNER_TOKEN", "test-runner-token")
    monkeypatch.setenv("RENDER_API_KEY", "test-render-api-key")
    monkeypatch.setenv("RENDER_WORKSPACE_ID", "test-workspace")
    monkeypatch.setenv("IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET", "test-attestation-secret-32-bytes-minimum")
    monkeypatch.setenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "true")
    monkeypatch.setenv("IRHCF_SANDBOX_ZERO_COST_CONFIRMED", "true")


def request_body(**overrides):
    body = {
        "protocolVersion": 2,
        "requestId": "12345678-1234-4234-8234-123456789abc",
        "command": "node --test",
        "timeoutMs": 30000,
        "files": [{"name": "index.test.js", "content": "require('node:test');"}],
    }
    body.update(overrides)
    return body


def test_health_checks_render_sandbox_api(monkeypatch):
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).get("/health")
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["ready"] is True
    assert response.json()["executionEnabled"] is True
    assert response.json()["runner"] == "irhcf-sandbox-runner"
    assert response.json()["protocolVersion"] == 2
    assert response.json()["attestationProtocol"] == "hmac-sha256-v2"
    assert client.calls == [("list_groups",)]


def test_health_is_live_but_not_ready_when_execution_is_disabled(monkeypatch):
    monkeypatch.setenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "false")
    monkeypatch.setattr(main, "_get_sandboxes", lambda: (_ for _ in ()).throw(AssertionError("must not contact Render")))
    response = TestClient(main.app).get("/health")
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["ready"] is False
    assert response.json()["executionEnabled"] is False
    assert "zero-spend" in response.json()["reason"]


def test_health_is_live_but_not_ready_when_render_credentials_missing(monkeypatch):
    monkeypatch.delenv("RENDER_API_KEY")
    response = TestClient(main.app).get("/health")
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["ready"] is False
    assert response.json()["executionEnabled"] is True


def test_execute_requires_bearer_token():
    response = TestClient(main.app).post("/v1/execute", json=request_body())
    assert response.status_code == 401


def test_zero_spend_policy_blocks_execution_before_creating_microvm(monkeypatch):
    monkeypatch.setenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "false")
    client = FakeSandboxClient()
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 503
    assert "zero-spend budget policy" in response.json()["detail"]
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
    assert result["requestId"] == "12345678-1234-4234-8234-123456789abc"
    signed = {key: result[key] for key in ("protocolVersion", "requestId", "passed", "exitCode", "stdout", "stderr", "durationMs", "timedOut", "isolation", "runnerId")}
    expected = hmac.new(b"test-attestation-secret-32-bytes-minimum", json.dumps(signed, separators=(",", ":"), ensure_ascii=False).encode(), hashlib.sha256).hexdigest()
    assert hmac.compare_digest(result["attestation"], expected)
    exec_call = next(call for call in client.calls if call[0] == "exec")
    assert exec_call[2] == "timeout -k 2 30s sh -lc 'cd /workspace && node --test'"
    create_call = next(call for call in client.calls if call[0] == "create")
    assert isinstance(create_call[1]["network_policy"], main.NetworkPolicy)
    assert create_call[1]["network_policy"].type == "deny-all"
    assert not any("test-render-api-key" in str(call) for call in client.calls)
    assert client.calls[-1] == ("terminate", "sandbox-test-1")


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


def test_rejects_unknown_request_fields():
    body = request_body(unexpectedControl="must-not-be-ignored")
    response = TestClient(main.app).post(
        "/v1/execute", json=body,
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 422


def test_timeout_rounds_up_to_preserve_requested_duration(monkeypatch):
    client = FakeSandboxClient(exit_code=0)
    monkeypatch.setattr(main, "_get_sandboxes", lambda: client)
    response = TestClient(main.app).post(
        "/v1/execute", json=request_body(timeoutMs=1500),
        headers={"Authorization": "Bearer test-runner-token"},
    )
    assert response.status_code == 200
    exec_call = next(call for call in client.calls if call[0] == "exec")
    assert exec_call[2] == "timeout -k 2 2s sh -lc 'cd /workspace && node --test'"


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



def test_execution_enabled_flag_defaults_to_false(monkeypatch):
    monkeypatch.delenv("IRHCF_SANDBOX_EXECUTION_ENABLED", raising=False)
    monkeypatch.delenv("IRHCF_SANDBOX_ZERO_COST_CONFIRMED", raising=False)
    assert main._execution_enabled() is False


def test_execution_requires_both_explicit_opt_ins(monkeypatch):
    monkeypatch.setenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "true")
    monkeypatch.setenv("IRHCF_SANDBOX_ZERO_COST_CONFIRMED", "false")
    assert main._execution_enabled() is False
    monkeypatch.setenv("IRHCF_SANDBOX_ZERO_COST_CONFIRMED", "true")
    assert main._execution_enabled() is True
    monkeypatch.setenv("IRHCF_SANDBOX_EXECUTION_ENABLED", "false")
    assert main._execution_enabled() is False
