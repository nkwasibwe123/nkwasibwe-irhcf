"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeReleaseQueueMonitor } = require("./n-rendering-power-release-monitor");

test("native release queue monitor reports queue depth and never enables release execution", async () => {
  const monitor = createNativeReleaseQueueMonitor({
    store: { countQueuedReleases: async () => 3 },
    providers: { readiness: () => ({ providerSetReady: true, runtimeReady: true, executionEnabled: true }) },
    logger: { warn() {} }
  });
  const result = await monitor.pollOnce();
  assert.equal(result.queueCount, 3);
  assert.equal(result.runtimeProviderReady, true);
  assert.equal(result.providerSetReady, true);
  assert.equal(result.providerExecutionGateOpen, true);
  assert.equal(result.executionEnabled, false);
  assert.equal(result.releaseExecutionEnabled, false);
  assert.equal(monitor.getRuntimeState().lastError, null);
});

test("native release queue monitor fails closed when the store query fails", async () => {
  const monitor = createNativeReleaseQueueMonitor({
    store: { countQueuedReleases: async () => { throw new Error("database unavailable"); } },
    providers: { readiness: () => ({ runtimeReady: true, executionEnabled: true }) },
    logger: { warn() {} }
  });
  const result = await monitor.pollOnce();
  assert.equal(result.error, "database unavailable");
  assert.equal(monitor.getRuntimeState().lastResult, null);
  assert.equal(monitor.getRuntimeState().lastError, "database unavailable");
});

test("native release queue monitor validates dependencies and supports disabled state", async () => {
  assert.throws(() => createNativeReleaseQueueMonitor({}), TypeError);
  const monitor = createNativeReleaseQueueMonitor({
    store: { countQueuedReleases: async () => 0 },
    providers: { readiness: () => ({}) },
    enabled: false
  });
  assert.deepEqual(await monitor.pollOnce(), { active: false, observed: false, executionEnabled: false, reason: "N_RP_RELEASE_MONITOR_DISABLED" });
  assert.equal(monitor.start().timerActive, false);
});

test("native release monitor exposes supervisor-compatible running state and stops cleanly", async () => {
  const monitor = createNativeReleaseQueueMonitor({
    store: { countQueuedReleases: async () => 0 },
    providers: { readiness: () => ({}) },
    pollIntervalMs: 5000
  });
  assert.equal(monitor.getRuntimeState().running, false);
  monitor.start();
  assert.equal(monitor.getRuntimeState().running, true);
  monitor.stop();
  assert.equal(monitor.getRuntimeState().running, false);
});


test("native release monitor rejects malformed queue counts and hostile readiness records", async () => {
  const invalidCount = createNativeReleaseQueueMonitor({
    store: { countQueuedReleases: async () => "3" },
    providers: { readiness: () => ({}) },
    logger: { warn() {} }
  });
  const countResult = await invalidCount.pollOnce();
  assert.equal(countResult.observed, false);
  assert.equal(invalidCount.getRuntimeState().lastError, "N_RP_RELEASE_QUEUE_COUNT_INVALID");

  let getterCalls = 0;
  const readiness = {};
  Object.defineProperty(readiness, "runtimeReady", {
    enumerable: true,
    get() { getterCalls += 1; return true; }
  });
  const invalidReadiness = createNativeReleaseQueueMonitor({
    store: { countQueuedReleases: async () => 1 },
    providers: { readiness: () => readiness },
    logger: { warn() {} }
  });
  const readinessResult = await invalidReadiness.pollOnce();
  assert.equal(readinessResult.observed, false);
  assert.equal(invalidReadiness.getRuntimeState().lastError, "N_RP_RELEASE_READINESS_INVALID");
  assert.equal(getterCalls, 0);
});

test("native release monitor coalesces concurrent polls and never enables execution", async () => {
  let resolveCount;
  let calls = 0;
  const monitor = createNativeReleaseQueueMonitor({
    store: { countQueuedReleases: () => { calls += 1; return new Promise(resolve => { resolveCount = resolve; }); } },
    providers: { readiness: () => ({ runtimeReady: true, providerSetReady: true, executionEnabled: true }) },
    logger: { info() {} }
  });
  const first = monitor.pollOnce();
  const second = monitor.pollOnce();
  assert.equal(first, second);
  assert.equal(calls, 1);
  resolveCount(2);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  assert.equal(a.queueCount, 2);
  assert.equal(a.executionEnabled, false);
  assert.equal(a.releaseExecutionEnabled, false);
});
