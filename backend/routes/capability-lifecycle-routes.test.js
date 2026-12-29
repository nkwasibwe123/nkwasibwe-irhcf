"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { createCapabilityLifecycleRouter } = require("./capability-lifecycle-routes");

async function withServer(router, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/capabilities/lifecycle", router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    await run("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function auth(_req, _res, next) { next(); }

test("runner status is authenticated and exposes only safe control-plane metadata", async () => {
  const original = {
    url: process.env.IRHCF_SANDBOX_RUNNER_URL,
    token: process.env.IRHCF_SANDBOX_RUNNER_TOKEN,
    secret: process.env.IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET,
    enabled: process.env.IRHCF_SANDBOX_EXECUTION_ENABLED,
    zero: process.env.IRHCF_SANDBOX_ZERO_COST_CONFIRMED
  };
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  try {
    process.env.IRHCF_SANDBOX_RUNNER_URL = "https://runner.example.invalid";
    process.env.IRHCF_SANDBOX_RUNNER_TOKEN = "private-runner-token";
    process.env.IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET = "a-secret-value-that-is-longer-than-32-characters";
    process.env.IRHCF_SANDBOX_EXECUTION_ENABLED = "false";
    process.env.IRHCF_SANDBOX_ZERO_COST_CONFIRMED = "false";
    globalThis.fetch = async (url, options) => {
      fetchCalls += 1;
      assert.equal(url, "https://runner.example.invalid/health");
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true, ready: false, controlPlaneReady: false, executionVerified: false,
          executionEnabled: false, runner: "irhcf-sandbox-runner",
          protocolVersion: 2, attestationProtocol: "hmac-sha256-v2",
          reason: "Sandbox execution is disabled by the zero-spend budget policy."
        })
      };
    };

    const router = createCapabilityLifecycleRouter({
      pool: { query: async () => ({ rows: [] }) },
      search: async () => [],
      generateText: async () => "",
      authenticateToken: auth
    });

    await withServer(router, async base => {
      const response = await originalFetch(base + "/api/capabilities/lifecycle/runner/status");
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.success, true);
      assert.equal(body.runner.name, "Nkwasibwe IRHCF Isolated Runner");
      assert.equal(body.runner.configured, true);
      assert.equal(body.runner.endpointConfigured, true);
      assert.equal(body.runner.healthEndpointReachable, true);
      assert.equal(body.runner.backendExecutionEnabled, false);
      assert.equal(body.runner.runnerExecutionEnabled, false);
      assert.equal(body.runner.executionAllowedByBothGates, false);
      assert.equal(body.runner.ready, false);
      assert.equal(body.runner.executionEnabled, false);
      assert.equal(body.runner.zeroCostConfirmed, false);
      assert.equal(body.runner.staticValidationAvailable, true);
      assert.equal(body.runner.isolatedExecutionAvailable, false);
      assert.equal(body.runner.executionPolicy, "fail_closed_zero_spend");
      assert.equal(body.runner.secretsExposed, false);
      assert.equal(JSON.stringify(body).includes("private-runner-token"), false);
      assert.equal(JSON.stringify(body).includes("a-secret-value"), false);
    });
    assert.equal(fetchCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({
      IRHCF_SANDBOX_RUNNER_URL: original.url,
      IRHCF_SANDBOX_RUNNER_TOKEN: original.token,
      IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: original.secret,
      IRHCF_SANDBOX_EXECUTION_ENABLED: original.enabled,
      IRHCF_SANDBOX_ZERO_COST_CONFIRMED: original.zero
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
