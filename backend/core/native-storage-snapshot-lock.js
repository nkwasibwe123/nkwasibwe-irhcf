"use strict";

const SNAPSHOT_LOCK_KEY = "731946205118";

function createNativeStorageSnapshotLock({ pool, lockKey = SNAPSHOT_LOCK_KEY } = {}) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error("Native storage snapshot lock requires a PostgreSQL pool.");
  }
  const key = String(lockKey);
  if (!/^-?\\d+$/.test(key)) throw new Error("Native storage snapshot lock key must be a bigint.");

  async function withLock(mode, task) {
    if (typeof task !== "function") throw new Error("Snapshot lock requires a task.");
    const client = await pool.connect();
    const acquire = mode === "exclusive" ? "pg_advisory_lock" : "pg_advisory_lock_shared";
    const release = mode === "exclusive" ? "pg_advisory_unlock" : "pg_advisory_unlock_shared";
    let acquired = false;
    try {
      await client.query(`SELECT ${acquire}($1::bigint)`, [key]);
      acquired = true;
      return await task();
    } finally {
      if (acquired) await client.query(`SELECT ${release}($1::bigint)`, [key]).catch(() => {});
      client.release();
    }
  }

  return Object.freeze({
    withMutationLock: task => withLock("shared", task),
    withBackupLock: task => withLock("exclusive", task)
  });
}

module.exports = { SNAPSHOT_LOCK_KEY, createNativeStorageSnapshotLock };
