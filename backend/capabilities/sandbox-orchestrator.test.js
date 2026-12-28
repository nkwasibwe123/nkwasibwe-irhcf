"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSandboxOrchestrator, PROFILES } = require("./sandbox-orchestrator");

const files = [{ name: "index.js", content: "module.exports = 1;" }];
const enabledEnv = {
  IRHCF_SANDBOX_EXECUTION_ENABLED: "true",
  IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true"
};

function attestedResult(overrides = {}) {
  return {
    passed: true, exitCode: 0, timedOut: false,
    isolation: "microvm", runnerId: "runner-job-1",
    verification: { attestationVerifiedByClient: true, attestationProtocol: "hmac-sha256-v2" },
    ...overrides
  };
}

test("exposes explicit profiles and defaults to static-only operation", async () => {
  const orchestrator = createSandboxOrchestrator({ env: {} });
  assert.deepEqual(Object.keys(PROFILES), ["static_validation", "node_tests", "python_tests"]);
  assert.equal(orchestrator.status().isolatedExecutionAuthorized, false);
  const result = await orchestrator.run({ profile: "node_tests", files });
  assert.equal(result.status, "blocked");
  assert.equal(result.code, "SANDBOX_ZERO_SPEND_DISABLED");
  assert.equal(result.testsExecuted, false);
});

test("static profile reports only syntax and input validation, then cleans workspace", async () => {
  let cleaned = false;
  const orchestrator = createSandboxOrchestrator({
    env: {},
    staticBuilder: async () => ({ root: "/tmp/irhcf-sandbox-test", syntaxChecked: ["index.js"] }),
    staticCleaner: async () => { cleaned = true; return true; }
  });
  const result = await orchestrator.run({ profile: "static_validation", files });
  assert.equal(result.status, "static_checks_passed");
  assert.deepEqual(result.syntaxChecked, ["index.js"]);
  assert.equal(result.sandboxExecuted, false);
  assert.equal(result.testsExecuted, false);
  assert.equal(result.isolation, "host_static_validation");
  assert.equal(cleaned, true);
});

test("isolated profile invokes adapter only with both zero-cost flags and accepts verified evidence", async () => {
  let request;
  const orchestrator = createSandboxOrchestrator({
    env: enabledEnv,
    isolatedRunner: async value => { request = value; return attestedResult(); }
  });
  const result = await orchestrator.run({ profile: "node_tests", files, timeoutMs: 999999 });
  assert.equal(request.command, "node --test");
  assert.equal(request.timeoutMs, 120000);
  assert.equal(result.status, "passed");
  assert.equal(result.attestationVerified, true);
  assert.equal(result.promotion, "NOT_APPROVED");
});

test("does not claim test success for unsigned or failed runner output", async () => {
  const orchestrator = createSandboxOrchestrator({
    env: enabledEnv,
    isolatedRunner: async () => attestedResult({ verification: undefined })
  });
  const result = await orchestrator.run({ profile: "node_tests", files });
  assert.equal(result.status, "failed_or_untrusted");
  assert.equal(result.attestationVerified, false);
  assert.equal(result.isolation, "unverified");
});

test("rejects unknown profiles and unsafe input before invoking a runner", async () => {
  let called = false;
  const orchestrator = createSandboxOrchestrator({
    env: enabledEnv,
    isolatedRunner: async () => { called = true; return attestedResult(); }
  });
  assert.equal((await orchestrator.run({ profile: "magic", files })).code, "SANDBOX_PROFILE_UNKNOWN");
  assert.equal((await orchestrator.run({ profile: "node_tests", files: [{ name: "../escape.js", content: "x" }] })).code, "SANDBOX_INPUT_INVALID");
  assert.equal(called, false);
});

test("bounds concurrency and queue capacity", async () => {
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  let started = 0;
  const orchestrator = createSandboxOrchestrator({
    env: enabledEnv, maxConcurrentJobs: 1, maxQueuedJobs: 0,
    isolatedRunner: async () => { started += 1; await firstGate; return attestedResult(); }
  });
  const first = orchestrator.run({ profile: "node_tests", files });
  await new Promise(resolve => setTimeout(resolve, 10));
  const second = await orchestrator.run({ profile: "node_tests", files });
  assert.equal(second.code, "SANDBOX_CAPACITY_FULL");
  assert.equal(started, 1);
  releaseFirst();
  assert.equal((await first).status, "passed");
  assert.equal(orchestrator.status().activeJobs, 0);
});

test("admits queued jobs FIFO without exceeding the concurrency limit", async () => {
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  let running = 0;
  let maximumRunning = 0;
  const order = [];
  const orchestrator = createSandboxOrchestrator({
    env: enabledEnv, maxConcurrentJobs: 1, maxQueuedJobs: 3,
    isolatedRunner: async () => {
      running += 1;
      maximumRunning = Math.max(maximumRunning, running);
      order.push(order.length + 1);
      await gate;
      running -= 1;
      return attestedResult();
    }
  });
  const first = orchestrator.run({ profile: "node_tests", files });
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = orchestrator.run({ profile: "node_tests", files });
  const third = orchestrator.run({ profile: "node_tests", files });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(orchestrator.status().activeJobs, 1);
  assert.equal(orchestrator.status().queuedJobs, 2);
  releaseGate();
  const results = await Promise.all([first, second, third]);
  assert.deepEqual(results.map(result => result.status), ["passed", "passed", "passed"]);
  assert.equal(maximumRunning, 1);
  assert.deepEqual(order, [1, 2, 3]);
  assert.equal(orchestrator.status().activeJobs, 0);
  assert.equal(orchestrator.status().queuedJobs, 0);
});

test("removes an aborted waiter from the queue without consuming capacity", async () => {
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  const orchestrator = createSandboxOrchestrator({
    env: enabledEnv, maxConcurrentJobs: 1, maxQueuedJobs: 2,
    isolatedRunner: async () => { await gate; return attestedResult(); }
  });
  const first = orchestrator.run({ profile: "node_tests", files });
  await new Promise(resolve => setTimeout(resolve, 5));
  const controller = new AbortController();
  const cancelled = orchestrator.run({ profile: "node_tests", files, signal: controller.signal });
  await new Promise(resolve => setTimeout(resolve, 5));
  controller.abort();
  assert.equal((await cancelled).status, "cancelled");
  assert.equal(orchestrator.status().queuedJobs, 0);
  releaseGate();
  assert.equal((await first).status, "passed");
  assert.equal(orchestrator.status().activeJobs, 0);
});
test("does not claim a remote execution did not happen after an ambiguous runner error", async () => {
  const orchestrator = createSandboxOrchestrator({
    env: enabledEnv,
    isolatedRunner: async () => { throw Object.assign(new Error("connection lost after request"), { code: "SANDBOX_RUNNER_TRANSPORT_ERROR" }); }
  });
  const result = await orchestrator.run({ profile: "node_tests", files });
  assert.equal(result.status, "blocked");
  assert.equal(result.sandboxAttempted, true);
  assert.equal(result.sandboxExecuted, null);
  assert.equal(result.testsExecuted, null);
  assert.equal(result.executionOutcome, "unknown_after_runner_request");
});
