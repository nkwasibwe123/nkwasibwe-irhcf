"use strict";

const SNAPSHOT_LOCK_KEY = "731946205118";

function createNativeStorageSnapshotLock({ pool, lockKey = SNAPSHOT_LOCK_KEY } = {}) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error("Native storage snapshot lock requires a PostgreSQL pool.");
  }
  // The lock holds one dedicated pool connection while the protected task
  // performs its own repository queries through the pool. A single-connection
  // pool would therefore wait forever for the connection held by this lock.
  const configuredMax = Number(pool.options?.max);
  if (Number.isFinite(configuredMax) && configuredMax > 0 && configuredMax < 2) {
    const error = new Error("Native storage snapshot lock requires a PostgreSQL pool with at least two connections.");
    error.code = "N_STORAGE_POOL_CAPACITY_INVALID";
    throw error;
  }
  const key = String(lockKey);
  if (!/^-?\d+$/.test(key)) throw new Error("Native storage snapshot lock key must be a bigint.");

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
