"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeWorkerHealth } = require("./worker-health");

test("worker health distinguishes API readiness from optional worker degradation", () => {
  const health = summarizeWorkerHealth({
    running: true,
    lastCheckAt: "2026-12-30T10:00:00.000Z",
    workers: [
      { name: "task-engine", failures: 0, restarts: 0, workerState: { running: true } },
      { name: "schedule", failures: 1, restarts: 1, lastError: "temporary", workerState: { running: false } }
    ]
  });
  assert.equal(health.status, "degraded");
  assert.equal(health.ready, true);
  assert.equal(health.registered, 2);
  assert.equal(health.running, 1);
  assert.deepEqual(health.stopped.map(worker => worker.name), ["schedule"]);
});

test("worker health fails readiness when supervisor or durable task engine is down", () => {
  const stoppedEngine = summarizeWorkerHealth({
    running: true,
    workers: [{ name: "task-engine", workerState: { running: false } }]
  });
  assert.equal(stoppedEngine.ready, false);
  assert.equal(stoppedEngine.status, "degraded");

  const stoppedSupervisor = summarizeWorkerHealth({
    running: false,
    workers: [{ name: "task-engine", workerState: { running: true } }]
  });
  assert.equal(stoppedSupervisor.ready, false);
});

test("worker health does not report an unobservable registered worker as healthy", () => {
  const health = summarizeWorkerHealth({
    running: true,
    workers: [{ name: "schedule", workerState: null }]
  });
  assert.equal(health.status, "degraded");
  assert.deepEqual(health.unknown, ["schedule"]);
});
