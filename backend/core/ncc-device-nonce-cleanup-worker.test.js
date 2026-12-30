"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { NccDeviceNonceCleanupWorker } = require("./ncc-device-nonce-cleanup-worker");

test("removes expired nonces in bounded batches and stops after a short batch", async () => {
  const limits = [];
  let batch = 0;
  const pool = { async query(sql, params) {
    assert.match(sql, /expires_at <= CURRENT_TIMESTAMP/);
    assert.match(sql, /FOR UPDATE SKIP LOCKED/);
    limits.push(params[0]);
    batch += 1;
    return { rowCount: batch === 1 ? 500 : 7, rows: [] };
  }};
  const worker = new NccDeviceNonceCleanupWorker({
    pool, batchSize: 500, maxBatchesPerTick: 4, logger: { error() {} }
  });
  worker.running = true;
  const result = await worker.tick();
  assert.deepEqual(result, { skipped: false, deleted: 507 });
  assert.deepEqual(limits, [500, 500]);
  assert.equal(worker.getRuntimeState().lastDeleted, 507);
});

test("caps cleanup work per tick and prevents overlapping executions", async () => {
  let releaseFirst;
  let calls = 0;
  const pool = { query() {
    calls += 1;
    if (calls === 1) return new Promise(resolve => { releaseFirst = () => resolve({ rowCount: 500, rows: [] }); });
    return Promise.resolve({ rowCount: 0, rows: [] });
  }};
  const worker = new NccDeviceNonceCleanupWorker({
    pool, batchSize: 500, maxBatchesPerTick: 2, logger: { error() {} }
  });
  worker.running = true;
  const first = worker.tick();
  const overlap = await worker.tick();
  assert.deepEqual(overlap, { skipped: true, deleted: 0 });
  assert.equal(calls, 1);
  releaseFirst();
  const result = await first;
  assert.deepEqual(result, { skipped: false, deleted: 500 });
  assert.equal(calls, 2);
});

test("rejects missing database pool and reports failures without exposing data", async () => {
  assert.throws(() => new NccDeviceNonceCleanupWorker(), /requires PostgreSQL/);
  const worker = new NccDeviceNonceCleanupWorker({
    pool: { async query() { throw new Error("database unavailable"); } },
    logger: { error() {} }
  });
  worker.running = true;
  await assert.rejects(worker.tick(), /database unavailable/);
  assert.match(worker.getRuntimeState().lastError, /database unavailable/);
  assert.equal(worker.getRuntimeState().running, true);
});

test("starts once and stops its timer", () => {
  let starts = 0, clears = 0, callback;
  const worker = new NccDeviceNonceCleanupWorker({
    pool: { async query() { return { rowCount: 0, rows: [] }; } },
    setIntervalFn(fn) { starts += 1; callback = fn; return { unref() {} }; },
    clearIntervalFn() { clears += 1; },
    logger: { error() {} }
  });
  worker.start().start();
  assert.equal(starts, 1);
  assert.equal(worker.getRuntimeState().running, true);
  worker.stop();
  assert.equal(clears, 1);
  assert.equal(worker.getRuntimeState().running, false);
});
