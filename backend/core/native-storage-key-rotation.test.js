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
    async fail(current, workerId, code, batch) { calls.push(["fail", current.job_id, workerId, code, batch]); return current; }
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
  assert.equal(calls[0][4].scanned, 2);
  assert.equal(calls[0][4].rotated, 1);
  assert.equal(calls[0][4].failed, 1);
});

test("rotation worker coalesces overlapping runs", async () => {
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
  const worker = createNativeStorageKeyRotationWorker({ jobs, service, intervalMs: 60000, batchSize: 25 });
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


test("rotation repository saves a lease-fenced durable cursor and counters", async () => {
  let captured;
  const pool = {
    async query(sql, params) {
      captured = { sql: String(sql), params };
      return { rows: [{ job_id: params[0], state: "queued", scanned: 3, rotated: 3 }] };
    }
  };
  const repo = createNativeStorageKeyRotationRepository(pool);
  const current = job();
  const saved = await repo.saveProgress(current, "worker-a", {
    scanned: 3, rotated: 3, failed: 0, hasMore: true,
    nextCursor: {
      afterCreatedAt: "2026-12-30T10:00:00.000Z",
      afterId: "d8a8f44c-2d4f-4d1c-9a7a-6a1e2f1c3a4b"
    }
  });
  assert.equal(saved.state, "queued");
  assert.match(captured.sql, /lease_owner=\$2 AND lease_until>NOW\(\)/);
  assert.match(captured.sql, /cursor_created_at=\$3,cursor_object_id=\$4/);
  assert.equal(captured.params.length, 8);
  assert.equal(captured.params[2], "2026-12-30T10:00:00.000Z");
  assert.equal(captured.params[3], "d8a8f44c-2d4f-4d1c-9a7a-6a1e2f1c3a4b");
  assert.deepEqual(captured.params.slice(4), [3, 3, 0, false]);
});

test("rotation claim expires abandoned jobs after the bounded attempt budget", async () => {
  let sql = "";
  const pool = {
    async query(statement) {
      sql = String(statement);
      return { rows: [] };
    }
  };
  const repo = createNativeStorageKeyRotationRepository(pool);
  await repo.claim({ workerId: "worker-a", leaseMs: 300000 });
  assert.match(sql, /attempts >= max_attempts/);
  assert.match(sql, /N_STORAGE_ROTATION_ATTEMPTS_EXHAUSTED/);
  assert.match(sql, /attempts < max_attempts/);
});

test("rotation job reporting is account-scoped and bounded", async () => {
  let params;
  const pool = {
    async query(_sql, values) {
      params = values;
      return { rows: [{ job_id: "c8a8f44c-2d4f-4d1c-9a7a-6a1e2f1c3a4b", state: "failed" }] };
    }
  };
  const repo = createNativeStorageKeyRotationRepository(pool);
  const rows = await repo.list(7, { limit: 500 });
  assert.equal(rows.length, 1);
  assert.deepEqual(params, [7, 100]);
});


test("rotation repository persists partial failure counters without advancing the cursor", async () => {
  let captured;
  const pool = {
    async query(sql, params) {
      captured = { sql: String(sql), params };
      return { rows: [{ job_id: params[0], state: "failed", scanned: 2, rotated: 1, failed: 1 }] };
    }
  };
  const repo = createNativeStorageKeyRotationRepository(pool);
  const failed = await repo.fail(job(), "worker-a", "N_STORAGE_ROTATION_BATCH_PARTIAL_FAILURE", {
    scanned: 2, rotated: 1, failed: 1
  });
  assert.equal(failed.state, "failed");
  assert.match(captured.sql, /scanned=scanned\+\$4,rotated=rotated\+\$5,failed=failed\+\$6/);
  assert.deepEqual(captured.params.slice(3), [2, 1, 1]);
});
