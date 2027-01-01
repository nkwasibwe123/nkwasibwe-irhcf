"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { NccDeviceNonceCleanupWorker } = require("./ncc-device-nonce-cleanup-worker");

test("removes expired nonces and enrollment challenges in bounded batches", async () => {
  const calls = [];
  let nonceBatch = 0;
  const pool = { async query(sql, params) {
    assert.match(sql, /FOR UPDATE SKIP LOCKED/);
    calls.push({ kind: sql.includes("ncc_device_request_nonces") ? "nonce" : "challenge", limit: params[0] });
    if (sql.includes("ncc_device_request_nonces")) {
      nonceBatch += 1;
      return { rowCount: nonceBatch === 1 ? 500 : 7, rows: [] };
    }
    return { rowCount: 4, rows: [] };
  }};
  const worker = new NccDeviceNonceCleanupWorker({
    pool, batchSize: 500, maxBatchesPerTick: 4, logger: { error() {} }
  });
  worker.running = true;
  const result = await worker.tick();
  assert.deepEqual(result, { skipped: false, deleted: 511, deletedNonces: 507, deletedChallenges: 4 });
  assert.deepEqual(calls, [
    { kind: "nonce", limit: 500 }, { kind: "nonce", limit: 500 },
    { kind: "challenge", limit: 500 }
  ]);
  assert.equal(worker.getRuntimeState().lastDeleted, 511);
  assert.equal(worker.getRuntimeState().lastDeletedChallenges, 4);
});

test("caps cleanup work per tick and prevents overlapping executions", async () => {
  let releaseFirst;
  let calls = 0;
  const pool = { query(sql) {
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
  assert.deepEqual(result, { skipped: false, deleted: 500, deletedNonces: 500, deletedChallenges: 0 });
  assert.equal(calls, 3);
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
  let starts = 0, clears = 0;
  const worker = new NccDeviceNonceCleanupWorker({
    pool: { async query() { return { rowCount: 0, rows: [] }; } },
    setIntervalFn() { starts += 1; return { unref() {} }; },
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
