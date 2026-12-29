"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  PROTOCOL_VERSION, ATTESTATION_PROTOCOL, getRunnerConfig, isSandboxExecutionEnabled, checkSandboxRunner,
  runIsolatedCommand, ALLOWED_COMMANDS, MAX_TIMEOUT_MS, getRequestDeadlineMs,
  buildAttestationPayload
} = require("./sandbox-runner");

const files = [{ name: "index.js", content: "console.log('isolated');" }];
const secret = "test-attestation-secret-with-at-least-32-characters";
const configuredEnv = {
  NODE_ENV: "production",
  IRHCF_SANDBOX_RUNNER_URL: "https://sandbox.example.test",
  IRHCF_SANDBOX_RUNNER_TOKEN: "test-token",
  IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: secret,
  IRHCF_SANDBOX_EXECUTION_ENABLED: "true",
  IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true"
};

function signedResult(overrides = {}) {
  const result = {
    protocolVersion: PROTOCOL_VERSION, requestId: "123e4567-e89b-42d3-a456-426614174000", passed: true, exitCode: 0,
    stdout: "ok", stderr: "", durationMs: 10,
    timedOut: false, isolation: "microvm", runnerId: "test-runner",
    ...overrides
  };
  result.attestation = crypto.createHmac("sha256", secret)
    .update(JSON.stringify(buildAttestationPayload(result)))
    .digest("hex");
  return result;
}

test("backend deadline covers the complete bounded microVM lifecycle", () => {
  assert.equal(getRequestDeadlineMs(30000), 210000);
  assert.equal(getRequestDeadlineMs(MAX_TIMEOUT_MS), 300000);
  assert.equal(getRequestDeadlineMs(MAX_TIMEOUT_MS * 10), 300000);
});

test("execution enablement alone is insufficient without explicit zero-cost confirmation", async () => {
  assert.equal(isSandboxExecutionEnabled({ IRHCF_SANDBOX_EXECUTION_ENABLED: "true" }), false);
  let called = false;
  await assert.rejects(
    runIsolatedCommand({
      files, command: "node --test",
      env: { ...configuredEnv, IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "false" },
      fetchImpl: async () => { called = true; }
    }),
    error => error.code === "SANDBOX_EXECUTION_DISABLED"
  );
  assert.equal(called, false);
});

test("zero-spend policy blocks execution but permits a health-only liveness probe", async () => {
  assert.equal(isSandboxExecutionEnabled({}), false);
  let called = false;
  await assert.rejects(
    runIsolatedCommand({ files, command: "node --test", env: { ...configuredEnv, IRHCF_SANDBOX_EXECUTION_ENABLED: "false" }, fetchImpl: async () => { called = true; } }),
    error => error.code === "SANDBOX_EXECUTION_DISABLED"
  );
  assert.equal(called, false);
  const health = await checkSandboxRunner({
    env: { ...configuredEnv, IRHCF_SANDBOX_EXECUTION_ENABLED: "false" },
    fetchImpl: async (url, options) => {
      called = true;
      assert.equal(url, "https://sandbox.example.test/health");
      assert.equal(options.method, "GET");
      return { ok: true, status: 200, json: async () => ({
        ok: true, ready: false, controlPlaneReady: false, executionVerified: false,
        executionEnabled: false, runner: "irhcf-sandbox-runner",
        attestationProtocol: "hmac-sha256-v2",
        reason: "Sandbox execution is disabled by the zero-spend budget policy."
      }) };
    }
  });
  assert.equal(health.healthEndpointReachable, true);
  assert.equal(health.executionEnabled, false);
  assert.equal(health.ready, false);
  assert.match(health.reason, /zero-spend/);
  assert.equal(called, true);
});

test("runner fails closed when URL, bearer token or separate attestation secret is missing", async () => {
  assert.equal(getRunnerConfig({ ...configuredEnv, IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: "short" }).configured, false);
  await assert.rejects(
    runIsolatedCommand({ files, command: "node --test", env: {}, fetchImpl: async () => { throw new Error("must not call fetch"); } }),
    error => error.code === "SANDBOX_RUNNER_NOT_CONFIGURED"
  );
});

test("runner requires HTTPS outside local development", () => {
  assert.throws(
    () => getRunnerConfig({ NODE_ENV: "production", IRHCF_SANDBOX_RUNNER_URL: "http://sandbox.example.test", IRHCF_SANDBOX_RUNNER_TOKEN: "x", IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: secret }),
    error => error.code === "SANDBOX_RUNNER_HTTPS_REQUIRED"
  );
});

test("runner rejects commands outside the allowlist", async () => {
  await assert.rejects(
    runIsolatedCommand({ files, command: "sh -c rm -rf /", env: configuredEnv, fetchImpl: async () => { throw new Error("must not call fetch"); } }),
    error => error.code === "SANDBOX_COMMAND_NOT_ALLOWED"
  );
});

test("runner sends bounded requests and accepts only cryptographically attested results", async () => {
  let request;
  const result = await runIsolatedCommand({
    files, command: "node --test", timeoutMs: MAX_TIMEOUT_MS * 10,
    env: configuredEnv,
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return { ok: true, status: 200, text: async () => JSON.stringify(signedResult({ requestId: request.body.requestId })) };
    }
  });
  assert.equal(request.url, "https://sandbox.example.test/v1/execute");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.authorization, "Bearer test-token");
  assert.equal(request.body.timeoutMs, MAX_TIMEOUT_MS);
  assert.equal(request.body.protocolVersion, PROTOCOL_VERSION);
  assert.match(request.body.requestId, /^[0-9a-f-]{36}$/i);
  assert.equal(Object.hasOwn(request.body, "limits"), false);
  assert.deepEqual(Object.keys(request.body).sort(), ["command", "entry", "files", "protocolVersion", "requestId", "timeoutMs"].sort());
  assert.deepEqual(request.body.files, files);
  assert.equal(result.passed, true);
  assert.equal(result.requestId, request.body.requestId);
  assert.equal(result.isolation, "microvm");
  assert.equal(result.verification.attestationVerifiedByClient, true);
});

test("runner rejects a correctly signed response replayed for a different request ID", async () => {
  const replayed = signedResult({ requestId: "123e4567-e89b-42d3-a456-426614174000" });
  await assert.rejects(
    runIsolatedCommand({
      files, command: "node --test", env: configuredEnv,
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify(replayed) })
    }),
    error => error.code === "SANDBOX_RUNNER_INVALID_RESPONSE"
  );
});

test("runner rejects missing, invalid and tampered attestations", async () => {
  const cases = [
    requestId => ({ protocolVersion: PROTOCOL_VERSION, requestId, passed: true, exitCode: 0 }),
    requestId => {
      const result = signedResult({ requestId });
      result.stdout = "changed-after-signing";
      return result;
    },
    requestId => ({ ...signedResult({ requestId }), attestation: "not-a-signature" })
  ];
  for (const makePayload of cases) {
    await assert.rejects(
      runIsolatedCommand({
        files, command: ALLOWED_COMMANDS[0], env: configuredEnv,
        fetchImpl: async (_url, options) => {
          const requestId = JSON.parse(options.body).requestId;
          return { ok: true, status: 200, text: async () => JSON.stringify(makePayload(requestId)) };
        }
      }),
      error => error.code === "SANDBOX_RUNNER_ATTESTATION_INVALID"
    );
  }
});

test("runner rejects malformed responses and oversized output", async () => {
  await assert.rejects(
    runIsolatedCommand({
      files, command: ALLOWED_COMMANDS[0], env: configuredEnv,
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => "{}" })
    }),
    error => error.code === "SANDBOX_RUNNER_INVALID_RESPONSE"
  );
  await assert.rejects(
    runIsolatedCommand({
      files, command: ALLOWED_COMMANDS[0], env: configuredEnv,
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => "x".repeat(1024 * 1024 + 1) })
    }),
    error => error.code === "SANDBOX_RUNNER_RESPONSE_TOO_LARGE"
  );
});

test("sandbox health probe validates dedicated runner identity and attestation protocol", async () => {
  const result = await checkSandboxRunner({
    env: configuredEnv,
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://sandbox.example.test/health");
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      return { ok: true, status: 200, json: async () => ({
        ok: true, ready: true, controlPlaneReady: true, executionVerified: true, executionEnabled: true,
        runner: "irhcf-sandbox-runner", attestationProtocol: "hmac-sha256-v2"
      }) };
    }
  });
  assert.deepEqual(result, { configured: true, healthEndpointReachable: true, backendExecutionEnabled: true, runnerExecutionEnabled: true, executionEnabled: true, ready: true, controlPlaneReady: true, executionVerified: true, reason: null });
});

test("sandbox health probe does not confuse provider API access with proven microVM execution", async () => {
  const result = await checkSandboxRunner({
    env: configuredEnv,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      ok: true, ready: false, controlPlaneReady: true, executionVerified: false,
      executionEnabled: true, runner: "irhcf-sandbox-runner",
      attestationProtocol: "hmac-sha256-v2",
      reason: "A completed disposable microVM execution has not yet been verified."
    }) })
  });
  assert.equal(result.controlPlaneReady, true);
  assert.equal(result.executionVerified, false);
  assert.equal(result.ready, false);
});

test("sandbox health probe fails closed on wrong identity, protocol or unreachable runner", async () => {
  const wrong = await checkSandboxRunner({
    env: configuredEnv,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, runner: "other" }) })
  });
  assert.equal(wrong.ready, false);
  const wrongProtocol = await checkSandboxRunner({
    env: configuredEnv,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      ok: true, ready: true, executionEnabled: true,
      runner: "irhcf-sandbox-runner", attestationProtocol: "none"
    }) })
  });
  assert.equal(wrongProtocol.ready, false);
  const unreachable = await checkSandboxRunner({
    env: configuredEnv,
    fetchImpl: async () => { throw new Error("connection refused"); }
  });
  assert.equal(unreachable.ready, false);
  assert.match(unreachable.reason, /connection refused/);
});

test("sandbox health probe distinguishes live-but-disabled runner from execution readiness", async () => {
  const result = await checkSandboxRunner({
    env: configuredEnv,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      ok: true, ready: false, executionEnabled: false,
      runner: "irhcf-sandbox-runner", attestationProtocol: "hmac-sha256-v2",
      reason: "Sandbox execution is disabled by the zero-spend budget policy."
    }) })
  });
  assert.equal(result.configured, true);
  assert.equal(result.healthEndpointReachable, true);
  assert.equal(result.executionEnabled, false);
  assert.equal(result.ready, false);
  assert.equal(result.controlPlaneReady, false);
  assert.equal(result.executionVerified, false);
  assert.match(result.reason, /zero-spend/);
});


test("sandbox health probe treats HTTP 503 as not ready", async () => {
  const result = await checkSandboxRunner({
    env: configuredEnv,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ detail: { ok: false, reason: "Render Sandboxes API is not ready." } }) })
  });
  assert.deepEqual(result, {
    configured: true,
    ready: false,
    reason: "Sandbox health endpoint returned HTTP 503."
  });
});
