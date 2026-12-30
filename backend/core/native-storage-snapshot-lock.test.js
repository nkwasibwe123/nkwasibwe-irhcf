"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeStorageSnapshotLock } = require("./native-storage-snapshot-lock");

test("rejects a single-connection pool to prevent lock self-deadlock", () => {
  assert.throws(
    () => createNativeStorageSnapshotLock({ pool: { options: { max: 1 }, connect: async () => ({}) } }),
    error => error.code === "N_STORAGE_POOL_CAPACITY_INVALID"
  );
});

test("mutation lock acquires and releases a PostgreSQL shared advisory lock", async () => {
  const calls = [];
  const client = {
    async query(sql, values) { calls.push({ sql, values }); },
    release() { calls.push({ released: true }); }
  };
  const lock = createNativeStorageSnapshotLock({ pool: { connect: async () => client } });
  const result = await lock.withMutationLock(async () => "ok");
  assert.equal(result, "ok");
  assert.match(calls[0].sql, /pg_advisory_lock_shared/);
  assert.match(calls[1].sql, /pg_advisory_unlock_shared/);
  assert.equal(calls[2].released, true);
  assert.deepEqual(calls[0].values, calls[1].values);
});

test("backup lock acquires and releases an exclusive PostgreSQL advisory lock", async () => {
  const calls = [];
  const client = {
    async query(sql, values) { calls.push({ sql, values }); },
    release() { calls.push({ released: true }); }
  };
  const lock = createNativeStorageSnapshotLock({ pool: { connect: async () => client } });
  await assert.rejects(lock.withBackupLock(async () => { throw new Error("backup failed"); }), /backup failed/);
  assert.match(calls[0].sql, /pg_advisory_lock\(/);
  assert.match(calls[1].sql, /pg_advisory_unlock\(/);
  assert.equal(calls[2].released, true);
});

test("releases its database connection when lock acquisition fails", async () => {
  let released = false;
  const lock = createNativeStorageSnapshotLock({
    pool: { connect: async () => ({
      async query() { throw new Error("database unavailable"); },
      release() { released = true; }
    }) }
  });
  await assert.rejects(lock.withBackupLock(async () => true), /database unavailable/);
  assert.equal(released, true);
});
