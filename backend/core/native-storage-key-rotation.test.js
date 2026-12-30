"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ensureNativeStorageKeyRotationSchema,
  createNativeStorageKeyRotationRepository,
  createNativeStorageKeyRotationWorker
} = require("./native-storage-key-rotation");

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setIntervalFn(fn, ms) {
      const timer = { fn, ms, unrefCalled: false, unref() { this.unrefCalled = true; } };
      timers.push(timer);
      return timer;
    },
    clearIntervalFn(timer) { timer.cleared = true; }
  };
}

function job(overrides = {}) {
  return {
    job_id: "c8a8f44c-2d4f-4d1c-9a7a-6a1e2f1c3a4b",
    user_id: 7,
    source_key_id: "old-v1",
    target_key_id: "new-v2",
    cursor_created_at: null,
    cursor_object_id: null,
    ...overrides
  };
}

test("rotation schema creates a durable, uniquely scoped job ledger", async () => {
  const calls = [];
  const pool = { async query(sql) { calls.push(String(sql)); return { rows: [] }; } };
  await ensureNativeStorageKeyRotationSchema(pool);
  assert.match(calls[0], /CREATE TABLE IF NOT EXISTS native_storage_key_rotation_jobs/);
  assert.match(calls[0], /UNIQUE\(user_id, source_key_id, target_key_id\)/);
  assert.match(calls[0], /lease_until/);
  assert.match(calls[0], /cursor_created_at/);
});

test("rotation repository validates jobs and persists idempotent enqueue requests", async () => {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql: String(sql), params });
      return { rows: [{ job_id: params[0], user_id: params[1], state: "queued" }] };
    }
  };
  const repo = createNativeStorageKeyRotationRepository(pool);
  await assert.rejects(repo.enqueue({ userId: 0, sourceKeyId: "old-v1", targetKeyId: "new-v2" }),
    { code: "N_STORAGE_ROTATION_JOB_INVALID" });
  const saved = await repo.enqueue({ userId: 7, sourceKeyId: "old-v1", targetKeyId: "new-v2" });
  assert.equal(saved.state, "queued");
  assert.match(calls[0].sql, /ON CONFLICT \(user_id,source_key_id,target_key_id\)/);
  assert.equal(calls[0].params[1], 7);
});

test("rotation worker is disabled by default and rejects an automatic run", async () => {
  const worker = createNativeStorageKeyRotationWorker({
    jobs: { async claim() { throw new Error("must not run"); }, async renew() {}, async saveProgress() {}, async fail() {} },
    service: { async rotateEncryptionKeys() {} }
  });
  assert.equal(worker.getRuntimeState().enabled, false);
  await assert.rejects(worker.runOnce(), { code: "N_STORAGE_ROTATION_WORKER_DISABLED" });
  await worker.start();
  assert.equal(worker.getRuntimeState().running, false);
});

test("rotation worker processes a durable job in bounded batches and records completion", async () => {
  const timers = fakeTimers();
  const calls = [];
  const jobs = {
    async claim(args) { calls.push(["claim", args]); return job(); },
    async renew() { return true; },
    async saveProgress(current, workerId, batch) {
      calls.push(["save", current.job_id, workerId, batch]);
      return { ...current, state: "completed" };
    },
    async fail(...args) { calls.push(["fail", ...args]); }
  };
  const service = {
    async rotateEncryptionKeys(userId, source, target, options) {
      calls.push(["rotate", userId, source, target, options]);
      return { scanned: 2, rotated: 2, failed: 0, hasMore: false, nextCursor: null };
    }
  };
  const worker = createNativeStorageKeyRotationWorker({
    jobs, service, intervalMs: 60000, batchSize: 2,
    setIntervalFn: timers.setIntervalFn, clearIntervalFn: timers.clearIntervalFn
  });
  await worker.start();
  assert.equal(worker.getRuntimeState().running, true);
  const result = await worker.runOnce();
  assert.equal(result.claimed, true);
  assert.equal(result.completed, true);
  assert.equal(result.rotated, 2);
  assert.equal(calls.find(item => item[0] === "rotate")[4].limit, 2);
  assert.equal(calls.filter(item => item[0] === "save").length, 1);
  assert.equal(worker.getRuntimeState().lastResult.completed, true);
  await worker.stop();
  assert.equal(timers.timers[0].cleared, true);
});

test("rotation worker pauses a partially failed batch without advancing its cursor", async () => {
  const calls = [];
  const jobs = {
    async claim() { return job(); },
    async renew() { return true; },
    async saveProgress() { calls.push("save"); },
    async fail(current, workerId, code) { calls.push(["fail", current.job_id, workerId, code]); return current; }
  };
  const service = {
    async rotateEncryptionKeys() {
      return { scanned: 2, rotated: 1, failed: 1, hasMore: true, nextCursor: { afterCreatedAt: "2026-01-01", afterId: "d8a8f44c-2d4f-4d1c-9a7a-6a1e2f1c3a4b" } };
    }
  };
  const worker = createNativeStorageKeyRotationWorker({ jobs, service, intervalMs: 60000 });
  await assert.rejects(worker.runOnce(), { code: "N_STORAGE_ROTATION_BATCH_PARTIAL_FAILURE" });
  assert.equal(calls.includes("save"), false);
  assert.equal(calls[0][0], "fail");
});

test("rotation worker coalesces overlapping runs and caps batches at 25", async () => {
  let release;
  let claims = 0;
  const jobs = {
    async claim() { claims += 1; return job(); },
    async renew() { return true; },
    async saveProgress(current) { return { ...current, state: "completed" }; },
    async fail() {}
  };
  const service = {
    async rotateEncryptionKeys() {
      await new Promise(resolve => { release = resolve; });
      return { scanned: 1, rotated: 1, failed: 0, hasMore: false, nextCursor: null };
    }
  };
  const worker = createNativeStorageKeyRotationWorker({ jobs, service, intervalMs: 60000, batchSize: 100 });
  const first = worker.runOnce();
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const second = worker.runOnce();
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(claims, 1);
  assert.deepEqual(a, b);
  assert.equal(worker.getRuntimeState().batchSize, 25);
});

test("rotation worker rejects unsafe schedules and batch sizes", () => {
  const base = {
    jobs: { claim() {}, renew() {}, saveProgress() {}, fail() {} },
    service: { rotateEncryptionKeys() {} }
  };
  assert.throws(() => createNativeStorageKeyRotationWorker({ ...base, intervalMs: 1000 }),
    { code: "N_STORAGE_ROTATION_CONFIG_INVALID" });
  assert.throws(() => createNativeStorageKeyRotationWorker({ ...base, batchSize: 26 }),
    { code: "N_STORAGE_ROTATION_CONFIG_INVALID" });
});
