"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getRunnerConfig,
  isSandboxExecutionEnabled,
  checkSandboxRunner,
  runIsolatedCommand,
  ALLOWED_COMMANDS,
  MAX_TIMEOUT_MS
} = require("./sandbox-runner");

const files = [{ name: "index.js", content: "console.log('isolated');" }];
const configuredEnv = {
  NODE_ENV: "production",
  IRHCF_SANDBOX_RUNNER_URL: "https://sandbox.example.test",
  IRHCF_SANDBOX_RUNNER_TOKEN: "test-token",
  IRHCF_SANDBOX_EXECUTION_ENABLED: "true"
};

test("zero-spend policy disables execution by default and prevents outbound calls", async () => {
  assert.equal(isSandboxExecutionEnabled({}), false);
  let called = false;
  await assert.rejects(
    runIsolatedCommand({ files, command: "node --test", env: { ...configuredEnv, IRHCF_SANDBOX_EXECUTION_ENABLED: "false" }, fetchImpl: async () => { called = true; } }),
    error => error.code === "SANDBOX_EXECUTION_DISABLED"
  );
  assert.equal(called, false);
  const health = await checkSandboxRunner({ env: { ...configuredEnv, IRHCF_SANDBOX_EXECUTION_ENABLED: "false" }, fetchImpl: async () => { called = true; } });
  assert.equal(health.ready, false);
  assert.match(health.reason, /zero-spend/);
  assert.equal(called, false);
});

test("runner fails closed when not configured", async () => {
  await assert.rejects(
    runIsolatedCommand({ files, command: "node --test", env: {}, fetchImpl: async () => { throw new Error("must not call fetch"); } }),
    error => error.code === "SANDBOX_RUNNER_NOT_CONFIGURED"
  );
});

test("runner requires HTTPS outside local development", () => {
  assert.throws(
    () => getRunnerConfig({ NODE_ENV: "production", IRHCF_SANDBOX_RUNNER_URL: "http://sandbox.example.test", IRHCF_SANDBOX_RUNNER_TOKEN: "x" }),
    error => error.code === "SANDBOX_RUNNER_HTTPS_REQUIRED"
  );
});

test("runner rejects commands outside the allowlist", async () => {
  await assert.rejects(
    runIsolatedCommand({ files, command: "sh -c rm -rf /", env: configuredEnv, fetchImpl: async () => { throw new Error("must not call fetch"); } }),
    error => error.code === "SANDBOX_COMMAND_NOT_ALLOWED"
  );
});

test("runner sends bounded requests and returns an explicitly unverified result", async () => {
  let request;
  const result = await runIsolatedCommand({
    files,
    command: "node --test",
    timeoutMs: MAX_TIMEOUT_MS * 10,
    env: configuredEnv,
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          protocolVersion: 1, passed: true, exitCode: 0,
          stdout: "ok", stderr: "", durationMs: 10,
          isolation: "microvm", runnerId: "test-runner"
        })
      };
    }
  });

  assert.equal(request.url, "https://sandbox.example.test/v1/execute");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.authorization, "Bearer test-token");
  assert.equal(request.body.timeoutMs, MAX_TIMEOUT_MS);
  assert.equal(Object.hasOwn(request.body, "limits"), false);
  assert.deepEqual(Object.keys(request.body).sort(), ["command", "entry", "files", "protocolVersion", "timeoutMs"].sort());
  assert.deepEqual(request.body.files, files);
  assert.equal(result.passed, true);
  assert.equal(result.isolation, "microvm");
  assert.equal(result.verification.isolationVerifiedByClient, false);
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

test("sandbox health probe validates the dedicated runner identity", async () => {
  const result = await checkSandboxRunner({
    env: configuredEnv,
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://sandbox.example.test/health");
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      return { ok: true, status: 200, json: async () => ({ ok: true, ready: true, executionEnabled: true, runner: "irhcf-sandbox-runner" }) };
    }
  });
  assert.deepEqual(result, { configured: true, ready: true, reason: null });
});

test("sandbox health probe fails closed on wrong identity or unreachable runner", async () => {
  const wrong = await checkSandboxRunner({
    env: configuredEnv,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, runner: "other" }) })
  });
  assert.equal(wrong.ready, false);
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
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true, ready: false, executionEnabled: false,
        runner: "irhcf-sandbox-runner",
        reason: "Sandbox execution is disabled by the zero-spend budget policy."
      })
    })
  });
  assert.equal(result.configured, true);
  assert.equal(result.ready, false);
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
