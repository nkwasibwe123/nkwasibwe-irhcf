"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeBuildQueueMonitor } = require("./n-rendering-power-build-monitor");

function harness(options = {}) {
  let intervalCallback = null;
  let cleared = false;
  const logs = [];
  let listCalls = 0;
  let claimCalls = 0;
  const monitor = createNativeBuildQueueMonitor({
    store: {
      async listQueuedBuilds() { listCalls += 1; return [{ id: "build-1" }]; },
      async countQueuedBuilds() { return 1; },
      async claimNextBuild() { claimCalls += 1; throw new Error("monitor must never claim work"); }
    },
    providers: { readiness: () => ({ buildReady: true, executionEnabled: false }) },
    logger: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args) },
    setIntervalFn: callback => { intervalCallback = callback; return { unref() {} }; },
    clearIntervalFn: () => { cleared = true; },
    ...options
  });
  return { monitor, logs, get listCalls() { return listCalls; }, get claimCalls() { return claimCalls; }, tick: () => intervalCallback?.(), get cleared() { return cleared; } };
}

test("native build queue monitor is active by default but never claims or executes builds", async () => {
  const h = harness();
  assert.equal(h.monitor.getRuntimeState().active, true);
  assert.equal(h.monitor.getRuntimeState().executionEnabled, false);
  const result = await h.monitor.pollOnce();
  assert.equal(result.active, true);
  assert.equal(result.observed, true);
  assert.equal(result.queueCount, 1);
  assert.equal(result.queueSampleCount, 1);
  assert.equal(result.executionEnabled, false);
  assert.equal(result.blockedReason, "N_RP_BUILD_EXECUTION_DISABLED");
  assert.equal(h.listCalls, 1);
  assert.equal(h.claimCalls, 0);
  assert.ok(h.logs.length > 0);
});

test("native build queue monitor starts and stops its bounded polling timer", async () => {
  const h = harness({ pollIntervalMs: 1000 });
  h.monitor.start();
  assert.equal(h.monitor.getRuntimeState().running, true);
  assert.equal(h.monitor.getRuntimeState().pollIntervalMs, 5000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.listCalls, 1);
  h.monitor.stop();
  assert.equal(h.monitor.getRuntimeState().running, false);
  assert.equal(h.cleared, true);
});

test("native build queue monitor can be explicitly disabled and fails closed on poll errors", async () => {
  const disabled = harness({ enabled: false });
  disabled.monitor.start();
  assert.equal(disabled.monitor.getRuntimeState().running, false);
  assert.equal((await disabled.monitor.pollOnce()).reason, "N_RP_BUILD_MONITOR_DISABLED");
  const failed = createNativeBuildQueueMonitor({
    store: { listQueuedBuilds: async () => { throw Object.assign(new Error("database unavailable"), { code: "DB_DOWN" }); } },
    providers: { readiness: () => ({ buildReady: false }) },
    logger: { warn() {} }
  });
  const result = await failed.pollOnce();
  assert.equal(result.observed, false);
  assert.equal(result.executionEnabled, false);
  assert.equal(failed.getRuntimeState().lastError, "DB_DOWN");
});
