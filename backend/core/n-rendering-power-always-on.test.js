"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const serverSource = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");

test("N-RP autonomous build worker and queue monitors are always enabled in server wiring", () => {
  const buildMonitor = serverSource.match(/const nativeNRenderingPowerBuildMonitor = createNativeBuildQueueMonitor\(\{([\s\S]*?)\n\}\);/);
  const releaseMonitor = serverSource.match(/const nativeNRenderingPowerReleaseMonitor = createNativeReleaseQueueMonitor\(\{([\s\S]*?)\n\}\);/);
  const buildWorker = serverSource.match(/const nativeNRenderingPowerBuildWorker = createNativeBuildWorker\(\{([\s\S]*?)\n\}\);/);
  assert.ok(buildMonitor, "build queue monitor must be instantiated");
  assert.ok(releaseMonitor, "release queue monitor must be instantiated");
  assert.ok(buildWorker, "autonomous build worker must be instantiated");
  for (const [name, block] of [["build monitor", buildMonitor[1]], ["release monitor", releaseMonitor[1]], ["build worker", buildWorker[1]]]) {
    assert.match(block, /enabled:\\s*true/, name + " must be always enabled");
  }
  assert.doesNotMatch(serverSource, /N_RP_BUILD_WORKER_ENABLED|N_RP_RELEASE_MONITOR_ENABLED/,
    "environment flags must not be able to disable always-on N-RP workers");
  const supervisor = serverSource.match(/const workerSupervisor = new WorkerSupervisor\(\{([\s\S]*?)\n\}\);/);
  assert.ok(supervisor, "worker supervisor must be configured");
  for (const name of ["n-rendering-power-build-monitor", "n-rendering-power-release-monitor", "n-rendering-power-build-worker"]) {
    assert.match(supervisor[1], new RegExp('name: "' + name + '"'), name + " must be supervised unconditionally");
  }
});
