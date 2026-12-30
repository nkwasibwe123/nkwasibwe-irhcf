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

test("mutation and backup locks use non-blocking exclusive acquisition and release", async () => {
  for (const method of ["withMutationLock", "withBackupLock"]) {
    const calls = [];
    const client = {
      async query(sql, values) {
        calls.push({ sql, values });
        if (/pg_try_advisory_lock/.test(sql)) return { rows: [{ locked: true }] };
        return { rows: [] };
      },
      release() { calls.push({ released: true }); }
    };
    const lock = createNativeStorageSnapshotLock({
      pool: { connect: async () => client },
      retryDelayMs: 10
    });
    const result = await lock[method](async () => "ok");
    assert.equal(result, "ok");
    assert.match(calls[0].sql, /pg_try_advisory_lock/);
    assert.match(calls[1].sql, /pg_advisory_unlock/);
    assert.equal(calls[2].released, true);
    assert.deepEqual(calls[0].values, calls[1].values);
  }
});

test("lock waiters release their pool connection before retrying", async () => {
  let held = false;
  let attempts = 0;
  let firstEntered;
  let releaseFirst;
  const entered = new Promise(resolve => { firstEntered = resolve; });
  const gate = new Promise(resolve => { releaseFirst = resolve; });
  const events = [];
  const pool = {
    async connect() {
      const number = ++attempts;
      return {
        async query(sql) {
          if (/pg_try_advisory_lock/.test(sql)) {
            const acquired = !held;
            if (acquired) held = true;
            events.push("try:" + number + ":" + acquired);
            return { rows: [{ locked: acquired }] };
          }
          held = false;
          events.push("unlock:" + number);
          return { rows: [] };
        },
        release() { events.push("release:" + number); }
      };
    }
  };
  const lock = createNativeStorageSnapshotLock({ pool, retryDelayMs: 10 });
  const first = lock.withBackupLock(async () => {
    firstEntered();
    await gate;
  });
  await entered;
  const second = lock.withMutationLock(async () => { events.push("second-entered"); });
  while (!events.some(item => item === "try:2:false")) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.ok(events.indexOf("release:2") > events.indexOf("try:2:false"));
  releaseFirst();
  await Promise.all([first, second]);
  assert.ok(events.includes("second-entered"));
});

test("destroys a pool connection when advisory unlock fails", async () => {
  let releasedWith = null;
  const client = {
    async query(sql) {
      if (/pg_try_advisory_lock/.test(sql)) return { rows: [{ locked: true }] };
      throw new Error("unlock failed");
    },
    release(error) { releasedWith = error; }
  };
  const lock = createNativeStorageSnapshotLock({ pool: { connect: async () => client } });
  await lock.withMutationLock(async () => "done");
  assert.match(releasedWith.message, /unlock failed/);
});

test("releases its database connection when lock acquisition fails", async () => {
  let released = false;
  const lock = createNativeStorageSnapshotLock({
    pool: { connect: async () => ({
      async query() { throw new Error("database unavailable"); },
      release(error) { released = Boolean(error); }
    }) }
  });
  await assert.rejects(lock.withBackupLock(async () => true), /database unavailable/);
  assert.equal(released, true);
});
