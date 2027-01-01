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

test("native release queue monitor fails closed when store or provider readiness fails", async () => {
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
  assert.deepEqual(await monitor.pollOnce(), { active: false, skipped: true });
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
