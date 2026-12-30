"use strict";

const SNAPSHOT_LOCK_KEY = "731946205118";

function createNativeStorageSnapshotLock({ pool, lockKey = SNAPSHOT_LOCK_KEY, retryDelayMs = 50 } = {}) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error("Native storage snapshot lock requires a PostgreSQL pool.");
  }
  // The lock holds one dedicated connection while the protected task performs
  // its own pool queries. One additional connection is therefore required.
  const configuredMax = Number(pool.options?.max);
  if (Number.isFinite(configuredMax) && configuredMax > 0 && configuredMax < 2) {
    const error = new Error("Native storage snapshot lock requires a PostgreSQL pool with at least two connections.");
    error.code = "N_STORAGE_POOL_CAPACITY_INVALID";
    throw error;
  }
  const key = String(lockKey);
  if (!/^-?\d+$/.test(key)) throw new Error("Native storage snapshot lock key must be a bigint.");
  const delayMs = Math.max(10, Math.min(1000, Number(retryDelayMs) || 50));

  const wait = () => new Promise(resolve => setTimeout(resolve, delayMs));

  async function withLock(task) {
    if (typeof task !== "function") throw new Error("Snapshot lock requires a task.");
    let client;
    // Never hold a pool connection while waiting for another lock holder.
    // The exclusive lock also bounds active mutation lock holders to one,
    // leaving at least one connection available for repository queries.
    while (true) {
      client = await pool.connect();
      try {
        const result = await client.query("SELECT pg_try_advisory_lock($1::bigint) AS locked", [key]);
        if (result.rows?.[0]?.locked === true) break;
      } catch (error) {
        client.release(error);
        throw error;
      }
      client.release();
      await wait();
    }

    try {
      return await task();
    } finally {
      let releaseError = null;
      try {
        await client.query("SELECT pg_advisory_unlock($1::bigint)", [key]);
      } catch (error) {
        // Destroy a connection if unlock cannot be confirmed; returning a
        // session that may still own the advisory lock would poison the pool.
        releaseError = error;
      }
      client.release(releaseError || undefined);
    }
  }

  return Object.freeze({
    // Writes are intentionally serialized globally to avoid shared-lock
    // connection starvation with small pools and concurrent worker replicas.
    withMutationLock: task => withLock(task),
    withBackupLock: task => withLock(task)
  });
}

module.exports = { SNAPSHOT_LOCK_KEY, createNativeStorageSnapshotLock };
