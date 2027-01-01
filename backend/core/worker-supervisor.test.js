"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { WorkerSupervisor } = require("./worker-supervisor");

function fakeWorker({ running = false, failStarts = 0 } = {}) {
  let isRunning = running;
  let failures = failStarts;
  let starts = 0;
  return {
    start() { starts += 1; if (failures > 0) { failures -= 1; throw new Error("temporary"); } isRunning = true; },
    stop() { isRunning = false; },
    getRuntimeState() { return { running: isRunning }; },
    stats() { return { starts, isRunning }; }
  };
}

test("starts stopped workers and does not duplicate already-running workers", () => {
  const a = fakeWorker();
  const b = fakeWorker({ running: true });
  const supervisor = new WorkerSupervisor({ workers: [{ name: "a", instance: a }, { name: "b", instance: b }] });
  supervisor.start({ startImmediately: false });
  assert.equal(a.stats().starts, 1);
  assert.equal(b.stats().starts, 0);
  supervisor.stop();
});

test("restarts a worker that stopped after startup", async () => {
  const worker = fakeWorker({ running: true });
  const supervisor = new WorkerSupervisor({ restartBaseDelayMs: 1000 });
  supervisor.register("queue", worker);
  worker.stop();
  const result = await supervisor.tick();
  assert.equal(result[0].action, "restarted");
  assert.equal(worker.stats().isRunning, true);
  assert.equal(supervisor.getRuntimeState().workers[0].restarts, 1);
});

test("backs off after failed start and retries when delay expires", async () => {
  let time = 1000;
  const worker = fakeWorker({ failStarts: 1 });
  const supervisor = new WorkerSupervisor({ restartBaseDelayMs: 500, now: () => time });
  supervisor.register("queue", worker);
  const first = await supervisor.tick();
  assert.equal(first[0].action, "restart_failed");
  const second = await supervisor.tick();
  assert.equal(second[0].action, "backoff");
  time += 500;
  const third = await supervisor.tick();
  assert.equal(third[0].action, "restarted");
});

test("rejects duplicate or invalid worker registrations", () => {
  const supervisor = new WorkerSupervisor();
  const worker = fakeWorker();
  supervisor.register("queue", worker);
  assert.throws(() => supervisor.register("queue", worker), /already registered/);
  assert.throws(() => supervisor.register("", worker), /required/);
});

test("stop can stop all managed workers", () => {
  const worker = fakeWorker();
  const supervisor = new WorkerSupervisor({ workers: [{ name: "queue", instance: worker }] });
  supervisor.start({ startImmediately: false });
  supervisor.stop({ stopWorkers: true });
  assert.equal(worker.stats().isRunning, false);
  assert.equal(supervisor.getRuntimeState().running, false);
});

test("awaits asynchronous worker startup and applies restart backoff on rejection", async () => {
  let now = 5000;
  let attempts = 0;
  let running = false;
  const worker = {
    async start() {
      attempts += 1;
      if (attempts === 1) throw new Error("async startup failed");
      running = true;
    },
    getRuntimeState() { return { running }; }
  };
  const supervisor = new WorkerSupervisor({
    restartBaseDelayMs: 250,
    now: () => now,
    logger: { error() {} }
  });
  supervisor.register("async-queue", worker);

  const failed = await supervisor.tick();
  assert.equal(failed[0].action, "restart_failed");
  assert.equal(attempts, 1);

  const backedOff = await supervisor.tick();
  assert.equal(backedOff[0].action, "backoff");
  assert.equal(attempts, 1);

  now += 250;
  const recovered = await supervisor.tick();
  assert.equal(recovered[0].action, "restarted");
  assert.equal(attempts, 2);
  assert.equal(running, true);
});

test("does not launch a duplicate worker while asynchronous startup is pending", async () => {
  let resolveStart;
  let starts = 0;
  let running = false;
  const worker = {
    start() {
      starts += 1;
      return new Promise(resolve => { resolveStart = () => { running = true; resolve(); }; });
    },
    getRuntimeState() { return { running }; }
  };
  const supervisor = new WorkerSupervisor({
    workers: [{ name: "slow-worker", instance: worker }],
    setIntervalFn: () => null,
    logger: { error() {} }
  });
  supervisor.start({ startImmediately: false });
  const duringStartup = await supervisor.tick();
  assert.equal(duringStartup[0].action, "starting");
  assert.equal(starts, 1);
  resolveStart();
  await Promise.resolve();
  await Promise.resolve();
  const healthy = await supervisor.tick();
  assert.equal(healthy[0].action, "healthy");
  assert.equal(starts, 1);
  supervisor.stop();
});

test("stops a worker that finishes startup after supervisor shutdown", async () => {
  let resolveStart;
  let starts = 0;
  let stops = 0;
  let running = false;
  const worker = {
    start() {
      starts += 1;
      return new Promise(resolve => { resolveStart = () => { running = true; resolve(); }; });
    },
    stop() { stops += 1; running = false; },
    getRuntimeState() { return { running }; }
  };
  const supervisor = new WorkerSupervisor({
    workers: [{ name: "late-worker", instance: worker }],
    setIntervalFn: () => null,
    logger: { error() {} }
  });
  supervisor.start({ startImmediately: false });
  supervisor.stop({ stopWorkers: true });
  resolveStart();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(starts, 1);
  // Stop is requested immediately and again after the pending start settles;
  // worker stop() must therefore be idempotent.
  assert.equal(stops, 2);
  assert.equal(running, false);
  assert.equal(supervisor.getRuntimeState().running, false);
});

test("ignores a supervisor timer callback that runs after shutdown", async () => {
  let callback;
  let cleared = false;
  const worker = fakeWorker();
  const supervisor = new WorkerSupervisor({
    workers: [{ name: "queue", instance: worker }],
    setIntervalFn(fn) { callback = fn; return { timer: true }; },
    clearIntervalFn() { cleared = true; },
    logger: { error() {} }
  });
  supervisor.start({ startImmediately: false });
  assert.equal(worker.stats().starts, 1);
  supervisor.stop({ stopWorkers: false });
  assert.equal(cleared, true);
  worker.stop();
  callback();
  await Promise.resolve();
  assert.equal(worker.stats().starts, 1, "late timer callback must not restart a worker after shutdown");
  assert.equal(worker.stats().isRunning, false);
});
