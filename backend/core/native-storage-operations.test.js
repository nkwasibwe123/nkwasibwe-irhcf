"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ensureNativeStorageOperationsSchema,
  createNativeStorageOperationsRepository,
  createNativeStorageRecoveryWorker,
  withLeaseHeartbeat
} = require("./native-storage-operations");

const OP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OBJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("schema establishes durable state, lease and recovery index", async () => {
  const calls = [];
  await ensureNativeStorageOperationsSchema({ query: async sql => { calls.push(sql); return {}; } });
  assert.match(calls[0], /native_storage_operations/);
  assert.match(calls[0], /lease_until/);
  assert.match(calls[0], /ADD COLUMN IF NOT EXISTS storage_key/);
  assert.match(calls[0], /max_attempts/);
  assert.match(calls[0], /ADD COLUMN IF NOT EXISTS max_attempts/);
  assert.match(calls[0], /native_storage_operations_state_check/);
  assert.match(calls[0], /dead/);
  assert.match(calls[0], /FOR UPDATE SKIP LOCKED|CREATE INDEX/);
  assert.match(calls[0], /'pending','active','deleting','failed','completed'/);
});

test("repository validates operation identity and operation type", async () => {
  const pool = { query: async () => ({ rows: [], rowCount: 0 }), connect: async () => ({}) };
  const repository = createNativeStorageOperationsRepository(pool);
  await assert.rejects(repository.create({ operationId: "bad", userId: 3, objectId: OBJECT, operationType: "upload" }),
    { code: "N_STORAGE_OPERATION_INVALID" });
  await assert.rejects(repository.create({ operationId: OP, userId: 3, objectId: OBJECT, operationType: "unknown" }),
    { code: "N_STORAGE_OPERATION_INVALID" });
  await assert.rejects(repository.claim({ workerId: "../bad" }), { code: "N_STORAGE_WORKER_INVALID" });
});

test("inline reservation fences active uploads and deletes from recovery claims", async () => {
  let captured;
  const pool = {
    query: async (sql, params) => {
      captured = { sql: String(sql), params };
      return { rows: [{ operation_id: OP, state: "pending", lease_owner: "inline-owner" }] };
    },
    connect: async () => ({})
  };
  const repository = createNativeStorageOperationsRepository(pool);
  const reserved = await repository.reserveInline(OP, "inline-owner", 300000);
  assert.equal(reserved.lease_owner, "inline-owner");
  assert.match(captured.sql, /lease_owner IS NULL OR lease_owner=\$2 OR lease_until < NOW\(\)/);
  assert.match(captured.sql, /state IN \('pending','deleting','failed'\)/);
  assert.match(captured.sql, /storage_key=CASE WHEN operation_type='upload' THEN COALESCE\(storage_key,operation_id\)/);
  assert.deepEqual(captured.params, [OP, "inline-owner", 300000]);
});

test("claim uses bounded leases and SKIP LOCKED for concurrent workers", async () => {
  let captured;
  const pool = {
    query: async (sql, params) => {
      captured = { sql, params };
      return { rows: [{ operation_id: OP, operation_type: "upload" }] };
    },
    connect: async () => ({})
  };
  const repository = createNativeStorageOperationsRepository(pool);
  const rows = await repository.claim({ workerId: "worker-a", limit: 1000, leaseMs: 1 });
  assert.equal(rows.length, 1);
  assert.match(captured.sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(captured.sql, /attempts < max_attempts/);
  assert.match(captured.sql, /storage_key=CASE WHEN op.operation_type='upload' THEN COALESCE\(op.storage_key,op.operation_id\)/);
  assert.match(captured.sql, /state=.dead./);
  assert.match(captured.sql, /state IN \\('pending','active','deleting','failed'\\)/);
  assert.deepEqual(captured.params, [100, "worker-a", 5000]);
});

test("recovery worker processes upload and delete operations and records terminal states", async () => {
  const transitions = [];
  const calls = [];
  const operations = {
    async claim() {
      return [
        { operation_id: OP, operation_type: "upload" },
        { operation_id: OBJECT, operation_type: "delete" }
      ];
    },
    async transition(id, from, to, workerId) { transitions.push({ id, from, to, workerId }); return {}; },
    async renewLease() { return true; },
    async release() { throw new Error("unexpected release"); }
  };
  const worker = createNativeStorageRecoveryWorker({
    operations,
    handlers: {
      async upload(row) { calls.push("upload:" + row.operation_id); },
      async delete(row) { calls.push("delete:" + row.operation_id); }
    },
    workerId: "test-worker"
  });
  assert.deepEqual(await worker.runOnce(), { claimed: 2, completed: 2, failed: 0 });
  assert.deepEqual(calls, ["upload:" + OP, "delete:" + OBJECT]);
  assert.deepEqual(transitions.map(item => item.to), ["completed", "completed"]);
  assert.ok(transitions.every(item => item.workerId.startsWith("test-worker:")));
  assert.equal(new Set(transitions.map(item => item.workerId)).size, 1);
});

test("failed recovery releases its lease for a later retry", async () => {
  let released = null;
  const operations = {
    async claim() { return [{ operation_id: OP, operation_type: "upload" }]; },
    async transition() { throw new Error("should not transition"); },
    async renewLease() { return true; },
    async release(id, worker, code) { released = { id, worker, code }; return true; }
  };
  const worker = createNativeStorageRecoveryWorker({
    operations,
    handlers: {
      async upload() { const error = new Error("blob unavailable"); error.code = "BLOB_UNAVAILABLE"; throw error; },
      async delete() {}
    },
    workerId: "retry-worker"
  });
  assert.deepEqual(await worker.runOnce(), { claimed: 1, completed: 0, failed: 1 });
  assert.equal(released.id, OP);
  assert.ok(released.worker.startsWith("retry-worker:"));
  assert.equal(released.code, "BLOB_UNAVAILABLE");
});


test("state transitions are fenced by the current lease owner", async () => {
  let captured;
  const pool = {
    query: async (sql, params) => {
      captured = { sql, params };
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({})
  };
  const repository = createNativeStorageOperationsRepository(pool);
  const changed = await repository.transition(OP, ["pending"], "active", "worker-a");
  assert.equal(changed, null);
  assert.match(captured.sql, /lease_owner=\$5/);
  assert.match(captured.sql, /lease_until > NOW\(\)/);
  assert.equal(captured.params[4], "worker-a");
});

test("recovery worker releases lease when a fenced transition loses ownership", async () => {
  let released = false;
  const operations = {
    async claim() { return [{ operation_id: OP, operation_type: "upload" }]; },
    async transition() { return null; },
    async renewLease() { return true; },
    async release(id, worker) { released = id === OP && worker.startsWith("fenced-worker:"); return released; }
  };
  const worker = createNativeStorageRecoveryWorker({
    operations,
    handlers: { async upload() {}, async delete() {} },
    workerId: "fenced-worker"
  });
  assert.deepEqual(await worker.runOnce(), { claimed: 1, completed: 0, failed: 1 });
  assert.equal(released, true);
});


test("operation replay preserves the original ID and terminal state", async () => {
  const existing = { operation_id: OP, state: "completed", user_id: 3, object_id: OBJECT, operation_type: "upload" };
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql: String(sql), params });
      if (/INSERT INTO native_storage_operations/.test(sql)) return { rows: [] };
      return { rows: [existing] };
    },
    async connect() { return {}; }
  };
  const repository = createNativeStorageOperationsRepository(pool);
  const result = await repository.create({
    operationId: OBJECT, userId: 3, objectId: OBJECT, operationType: "upload"
  });
  assert.equal(result.operation_id, OP);
  assert.equal(result.state, "completed");
  assert.match(calls[0].sql, /DO NOTHING/);
  assert.match(calls[1].sql, /SELECT \* FROM native_storage_operations/);
});


test("lease renewal is fenced by owner, state and unexpired lease", async () => {
  let captured;
  const pool = {
    query: async (sql, params) => { captured = { sql: String(sql), params }; return { rowCount: 1, rows: [{ operation_id: OP }] }; },
    connect: async () => ({})
  };
  const repository = createNativeStorageOperationsRepository(pool);
  assert.equal(await repository.renewLease(OP, "worker-a", 120000), true);
  assert.match(captured.sql, /lease_owner=\$2/);
  assert.match(captured.sql, /lease_until > NOW\(\)/);
  assert.match(captured.sql, /state IN \('pending','active','deleting','failed'\)/);
  assert.deepEqual(captured.params, [OP, "worker-a", 120000]);
});

test("lease heartbeat aborts an in-flight task immediately when ownership is lost", async () => {
  let aborted = false;
  const operations = { async renewLease() { return false; } };
  const keepAlive = setTimeout(() => {}, 3000);
  try {
    await assert.rejects(withLeaseHeartbeat(operations, OP, "lease-worker", {
      leaseMs: 5000,
      intervalMs: 1000
    }, signal => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => {
        aborted = true;
        reject(signal.reason);
      }, { once: true });
    })), { code: "N_STORAGE_OPERATION_LEASE_LOST" });
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(aborted, true);
});

test("legacy active operations are reclaimed and finalized after their lease expires", async () => {
  let claimedArgs;
  let transitioned;
  const operations = {
    async claim(args) {
      claimedArgs = args;
      return [{ operation_id: OP, operation_type: "upload", state: "active" }];
    },
    async transition(id, from, to, owner) {
      transitioned = { id, from, to, owner };
      return {};
    },
    async renewLease() { return true; },
    async release() { throw new Error("unexpected release"); }
  };
  const worker = createNativeStorageRecoveryWorker({
    operations,
    handlers: { async upload() {}, async delete() {} },
    workerId: "legacy-active-worker"
  });
  assert.deepEqual(await worker.runOnce(), { claimed: 1, completed: 1, failed: 0 });
  assert.equal(claimedArgs.workerId.startsWith("legacy-active-worker:"), true);
  assert.deepEqual(transitioned.from, ["pending", "active", "failed"]);
  assert.equal(transitioned.to, "completed");
});

test("worker rejects incomplete recovery handlers", () => {
  assert.throws(() => createNativeStorageRecoveryWorker({}), /durable operations/);
});


test("recovery worker caps each claim batch at 25 operations", async () => {
  let claimArgs;
  const worker = createNativeStorageRecoveryWorker({
    operations: {
      async claim(args) { claimArgs = args; return []; },
      async transition() { return {}; },
      async renewLease() { return true; },
      async release() { return true; }
    },
    handlers: { async upload() {}, async delete() {} },
    workerId: "bounded-worker",
    batchSize: 1000
  });
  assert.deepEqual(await worker.runOnce(), { claimed: 0, completed: 0, failed: 0 });
  assert.equal(claimArgs.limit, 25);
  assert.equal(claimArgs.leaseMs, 300000);
});

test("recovery worker executes independent claimed operations concurrently", async () => {
  const ids = [OP, OBJECT];
  let started = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const handlers = {
    async upload() {
      started += 1;
      if (started === 2) release();
      await gate;
    },
    async delete() {
      started += 1;
      if (started === 2) release();
      await gate;
    }
  };
  const worker = createNativeStorageRecoveryWorker({
    operations: {
      async claim() { return ids.map((operation_id, index) => ({ operation_id, operation_type: index ? "delete" : "upload" })); },
      async transition() { return {}; },
      async renewLease() { return true; },
      async release() { return true; }
    },
    handlers,
    workerId: "parallel-worker"
  });
  assert.deepEqual(await worker.runOnce(), { claimed: 2, completed: 2, failed: 0 });
  assert.equal(started, 2);
});
