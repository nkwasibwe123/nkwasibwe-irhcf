"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createNativeStorageRuntime } = require("./native-storage-runtime");
const { WorkerSupervisor } = require("./worker-supervisor");

async function fixture(t) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-native-runtime-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql: String(sql), params });
      if (/INSERT INTO native_storage_key_rotation_jobs/.test(String(sql))) {
        return { rows: [{ job_id: params[0], user_id: params[1], source_key_id: params[2], target_key_id: params[3], state: "queued" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    async connect() {
      return {
        query: async sql => /pg_try_advisory_lock/.test(String(sql))
          ? ({ rows: [{ locked: true }], rowCount: 1 })
          : ({ rows: [], rowCount: 0 }),
        release() {}
      };
    }
  };
  const runtime = createNativeStorageRuntime({
    pool,
    rootDir,
    keyProvider: () => Buffer.alloc(32, 7),
    logger: { error() {} }
  });
  return { runtime, calls };
}

test("runtime requires an injected key provider and explicit storage root", () => {
  const pool = { query: async () => ({}), connect: async () => ({}) };
  assert.throws(() => createNativeStorageRuntime({ pool }), /storage root/);
  assert.throws(() => createNativeStorageRuntime({ pool, rootDir: "/tmp/native-storage-test" }),
    { code: "N_STORAGE_KEY_PROVIDER_REQUIRED" });
});

test("runtime initializes metadata and operation schemas before recovery", async t => {
  const { runtime, calls } = await fixture(t);
  await assert.rejects(runtime.recoveryWorker.start(), /Initialize native storage before starting recovery/);
  assert.deepEqual(await runtime.initialize(), { initialized: true, alreadyInitialized: false });
  assert.deepEqual(await runtime.initialize(), { initialized: true, alreadyInitialized: true });
  assert.equal(calls.length, 3);
  assert.match(calls[0].sql, /native_storage_objects/);
  assert.match(calls[1].sql, /native_storage_operations/);
  assert.match(calls[2].sql, /native_storage_key_rotation_jobs/);
  assert.equal(runtime.keyRotationWorker.getRuntimeState().enabled, false);
  assert.equal(runtime.getRuntimeState().encrypted, true);
});


test("concurrent initialize calls share one schema initialization", async t => {
  const { runtime, calls } = await fixture(t);
  const results = await Promise.all([
    runtime.initialize(),
    runtime.initialize(),
    runtime.initialize()
  ]);
  assert.equal(calls.length, 3);
  assert.equal(results.filter(result => result.alreadyInitialized === false).length, 1);
  assert.equal(results.filter(result => result.alreadyInitialized === true).length, 2);
  assert.equal(runtime.getRuntimeState().initialized, true);
});

test("composed recovery worker runs against durable operations and stops cleanly", async t => {
  const { runtime } = await fixture(t);
  await runtime.initialize();
  assert.deepEqual(await runtime.recoveryWorker.runOnce(), {
    claimed: 0, completed: 0, failed: 0
  });
  await runtime.recoveryWorker.start();
  assert.equal(runtime.recoveryWorker.getRuntimeState().running, true);
  await runtime.recoveryWorker.stop();
  assert.equal(runtime.recoveryWorker.getRuntimeState().running, false);
});

test("recovery worker can be registered with WorkerSupervisor", async t => {
  const { runtime } = await fixture(t);
  await runtime.initialize();
  const supervisor = new WorkerSupervisor({
    workers: [{ name: "native-storage-recovery", instance: runtime.recoveryWorker }],
    logger: { error() {} },
    pollIntervalMs: 1000
  });
  supervisor.start({ startImmediately: false });
  await supervisor.tick();
  assert.equal(supervisor.getRuntimeState().workers[0].workerState.running, true);
  supervisor.stop({ stopWorkers: true });
  await runtime.recoveryWorker.stop();
  assert.equal(runtime.recoveryWorker.getRuntimeState().running, false);
});


test("runtime exposes paired encrypted backup when a separate backup root is configured", async t => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-runtime-data-"));
  const backupRoot = path.join(path.dirname(rootDir), path.basename(rootDir) + "-backups");
  t.after(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(backupRoot, { recursive: true, force: true });
  });
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() {
      return {
        async query(sql) {
          if (/pg_try_advisory_lock/.test(String(sql))) return { rows: [{ locked: true }], rowCount: 1 };
          if (/SELECT id,user_id,display_name/.test(String(sql))) return { rows: [] };
          if (/SELECT operation_id/.test(String(sql))) return { rows: [] };
          if (/SELECT \(SELECT COUNT/.test(String(sql))) return { rows: [{ object_count: "0", operation_count: "0" }], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  const runtime = createNativeStorageRuntime({
    pool, rootDir, backupRoot,
    keyProvider: () => Buffer.alloc(32, 7),
    logger: { error() {} }
  });
  assert.equal(typeof runtime.backup.createBackup, "function");
  assert.equal(typeof runtime.backup.restoreBackup, "function");
  await runtime.initialize();
  const result = await runtime.backup.createBackup();
  assert.equal(result.fileBackup.objectCount, 0);
  assert.equal(result.encryptedMetadataBytes > 0, true);
});


test("runtime exposes trusted durable rotation scheduling after initialization", async t => {
  const { runtime, calls } = await fixture(t);
  await assert.rejects(runtime.startKeyRotation({
    userId: 7, sourceKeyId: "old-v1", targetKeyId: "new-v2"
  }), /Initialize native storage/);
  await runtime.initialize();
  const job = await runtime.startKeyRotation({
    userId: 7, sourceKeyId: "old-v1", targetKeyId: "new-v2"
  });
  assert.equal(job.user_id, 7);
  assert.equal(job.source_key_id, "old-v1");
  assert.equal(job.target_key_id, "new-v2");
  assert.match(calls.at(-1).sql, /native_storage_key_rotation_jobs/);
});


test("runtime exposes encryption key usage only after initialization", async t => {
  const { runtime } = await fixture(t);
  await assert.rejects(runtime.getEncryptionKeyUsage(7), /Initialize native storage/);
  await runtime.initialize();
  assert.deepEqual(await runtime.getEncryptionKeyUsage(7), []);
});
