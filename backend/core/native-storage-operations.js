"use strict";

const crypto = require("node:crypto");

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const STATES = new Set(["pending", "active", "deleting", "failed", "completed", "dead"]);

function operationError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function ensureNativeStorageOperationsSchema(pool) {
  if (!pool || typeof pool.query !== "function") throw new Error("Native storage operations require PostgreSQL.");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS native_storage_operations (
      operation_id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      object_id UUID NOT NULL,
      storage_key UUID,
      operation_type VARCHAR(12) NOT NULL CHECK (operation_type IN ('upload','delete')),
      state VARCHAR(12) NOT NULL CHECK (state IN ('pending','active','deleting','failed','completed','dead')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      max_attempts INTEGER NOT NULL DEFAULT 8 CHECK (max_attempts > 0),
      lease_owner VARCHAR(100),
      lease_until TIMESTAMPTZ,
      last_error_code VARCHAR(80),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id, object_id, operation_type)
    );
    ALTER TABLE native_storage_operations ADD COLUMN IF NOT EXISTS storage_key UUID;
    ALTER TABLE native_storage_operations
      ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 8 CHECK (max_attempts > 0);
    ALTER TABLE native_storage_operations
      DROP CONSTRAINT IF EXISTS native_storage_operations_state_check;
    ALTER TABLE native_storage_operations
      ADD CONSTRAINT native_storage_operations_state_check
      CHECK (state IN ('pending','active','deleting','failed','completed','dead'));
    CREATE INDEX IF NOT EXISTS idx_native_storage_operations_recovery_v2
      ON native_storage_operations(state, updated_at)
      WHERE state IN ('pending','active','deleting','failed');
    DROP INDEX IF EXISTS idx_native_storage_operations_recovery;
  `);
}


function withLeaseHeartbeat(operations, operationId, workerId, {
  leaseMs = 300000,
  intervalMs = 60000
} = {}, task) {
  if (!operations || typeof operations.renewLease !== "function" || typeof task !== "function") {
    throw new Error("Lease heartbeat requires a renewable operation and task.");
  }
  const controller = new AbortController();
  let active = true;
  let heartbeatError = null;
  let heartbeatPromise = Promise.resolve();
  const loseLease = error => {
    if (heartbeatError) return;
    heartbeatError = error;
    controller.abort(error);
  };
  const timer = setInterval(() => {
    if (!active || heartbeatError) return;
    heartbeatPromise = heartbeatPromise.then(async () => {
      if (!active || heartbeatError) return;
      const renewed = await operations.renewLease(operationId, workerId, leaseMs);
      if (!renewed) throw operationError("Storage operation lease was lost.", "N_STORAGE_OPERATION_LEASE_LOST");
    }).catch(loseLease);
  }, Math.max(1000, Math.min(intervalMs, Math.floor(leaseMs / 2))));
  if (typeof timer.unref === "function") timer.unref();
  return (async () => {
    let taskResult;
    let taskError;
    try {
      taskResult = await task(controller.signal);
    } catch (error) {
      taskError = error;
    } finally {
      active = false;
      clearInterval(timer);
      await heartbeatPromise;
    }
    if (heartbeatError) throw heartbeatError;
    if (taskError) throw taskError;
    return taskResult;
  })();
}

function createNativeStorageOperationsRepository(pool) {
  if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
    throw new Error("Native storage operations repository requires PostgreSQL.");
  }

  async function create({ operationId, userId, objectId, operationType, maxAttempts = 8, leaseOwner = null, leaseMs = 300000 }) {
    if (!UUID.test(String(operationId || "")) || !UUID.test(String(objectId || "")) ||
        !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0 ||
        !["upload", "delete"].includes(operationType) ||
        !Number.isSafeInteger(Number(maxAttempts)) || Number(maxAttempts) < 1 || Number(maxAttempts) > 50 ||
        (leaseOwner !== null && !/^[a-zA-Z0-9_.:-]{1,100}$/.test(String(leaseOwner))) ||
        !Number.isSafeInteger(Number(leaseMs)) || Number(leaseMs) < 5000 || Number(leaseMs) > 300000) {
      throw operationError("Invalid durable storage operation.", "N_STORAGE_OPERATION_INVALID");
    }
    const result = await pool.query(`
      INSERT INTO native_storage_operations
        (operation_id,user_id,object_id,operation_type,state,max_attempts,lease_owner,lease_until)
      VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $7::varchar IS NULL THEN NULL ELSE NOW() + ($8::bigint * INTERVAL '1 millisecond') END)
      ON CONFLICT (user_id,object_id,operation_type) DO NOTHING
      RETURNING *
    `, [operationId, Number(userId), objectId, operationType,
      operationType === "upload" ? "pending" : "deleting", Number(maxAttempts),
      leaseOwner === null ? null : String(leaseOwner), Number(leaseMs)]);
    if (result.rows[0]) return result.rows[0];

    // Idempotent replay returns the original ledger row without changing its
    // operation ID or reopening a completed/dead operation.
    const existing = await pool.query(`
      SELECT * FROM native_storage_operations
      WHERE user_id=$1 AND object_id=$2 AND operation_type=$3
      LIMIT 1
    `, [Number(userId), objectId, operationType]);
    return existing.rows[0] || null;
  }

  async function transition(operationId, expectedStates, nextState, workerId, errorCode = null) {
    if (!UUID.test(String(operationId || "")) || !Array.isArray(expectedStates) ||
        !expectedStates.length || !expectedStates.every(state => STATES.has(state)) ||
        !STATES.has(nextState) || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(String(workerId || ""))) {
      throw operationError("Invalid storage operation transition.", "N_STORAGE_OPERATION_TRANSITION_INVALID");
    }
    const result = await pool.query(`
      UPDATE native_storage_operations
      SET state=$3, last_error_code=$4, updated_at=NOW(), lease_owner=NULL, lease_until=NULL
      WHERE operation_id=$1 AND state = ANY($2::varchar[]) AND lease_owner=$5 AND lease_until > NOW()
      RETURNING *
    `, [operationId, expectedStates, nextState, errorCode, workerId]);
    return result.rows[0] || null;
  }

  async function claim({ workerId, limit = 25, leaseMs = 60000 } = {}) {
    const owner = String(workerId || "");
    const batch = Math.max(1, Math.min(100, Number(limit) || 25));
    const lease = Math.max(5000, Math.min(300000, Number(leaseMs) || 60000));
    if (!/^[a-zA-Z0-9_.:-]{1,100}$/.test(owner)) {
      throw operationError("A valid recovery worker ID is required.", "N_STORAGE_WORKER_INVALID");
    }
    const result = await pool.query(`
      WITH exhausted AS (
        UPDATE native_storage_operations
        SET state='dead', lease_owner=NULL, lease_until=NULL, updated_at=NOW()
        WHERE state IN ('pending','active','deleting','failed')
          AND attempts >= max_attempts
          AND (lease_until IS NULL OR lease_until < NOW())
        RETURNING operation_id
      ), candidates AS (
        SELECT operation_id FROM native_storage_operations
        WHERE state IN ('pending','active','deleting','failed')
          AND attempts < max_attempts
          AND (lease_until IS NULL OR lease_until < NOW())
        ORDER BY updated_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT $1
      )
      UPDATE native_storage_operations AS op
      SET lease_owner=$2, lease_until=NOW() + ($3::bigint * INTERVAL '1 millisecond'),
          storage_key=CASE WHEN op.operation_type='upload' THEN COALESCE(op.storage_key,op.operation_id) ELSE op.storage_key END,
          attempts=op.attempts+1, updated_at=NOW()
      FROM candidates
      WHERE op.operation_id=candidates.operation_id
      RETURNING op.*
    `, [batch, owner, lease]);
    return result.rows;
  }

  async function renewLease(operationId, workerId, leaseMs = 300000) {
    if (!UUID.test(String(operationId || "")) ||
        !/^[a-zA-Z0-9_.:-]{1,100}$/.test(String(workerId || "")) ||
        !Number.isSafeInteger(Number(leaseMs)) || Number(leaseMs) < 5000 || Number(leaseMs) > 300000) {
      throw operationError("Invalid storage lease renewal.", "N_STORAGE_OPERATION_TRANSITION_INVALID");
    }
    const result = await pool.query(`
      UPDATE native_storage_operations
      SET lease_until=NOW() + ($3::bigint * INTERVAL '1 millisecond'), updated_at=NOW()
      WHERE operation_id=$1 AND lease_owner=$2 AND lease_until > NOW()
        AND state IN ('pending','active','deleting','failed')
      RETURNING operation_id
    `, [operationId, workerId, Number(leaseMs)]);
    return result.rowCount === 1;
  }

  async function reserveInline(operationId, workerId, leaseMs = 300000) {
    if (!UUID.test(String(operationId || "")) ||
        !/^[a-zA-Z0-9_.:-]{1,100}$/.test(String(workerId || "")) ||
        !Number.isSafeInteger(Number(leaseMs)) || Number(leaseMs) < 5000 || Number(leaseMs) > 300000) {
      throw operationError("Invalid inline storage operation reservation.", "N_STORAGE_OPERATION_TRANSITION_INVALID");
    }
    const result = await pool.query(`
      UPDATE native_storage_operations
      SET lease_owner=$2, lease_until=NOW() + ($3::bigint * INTERVAL '1 millisecond'),
          storage_key=CASE WHEN operation_type='upload' THEN COALESCE(storage_key,operation_id) ELSE storage_key END,
          updated_at=NOW()
      WHERE operation_id=$1 AND state IN ('pending','deleting','failed')
        AND (lease_owner IS NULL OR lease_owner=$2 OR lease_until < NOW())
      RETURNING *
    `, [operationId, workerId, Number(leaseMs)]);
    return result.rows[0] || null;
  }

  async function completeInline(operationId, expectedStates, nextState) {
    if (!UUID.test(String(operationId || "")) || !Array.isArray(expectedStates) ||
        !expectedStates.length || !expectedStates.every(state => STATES.has(state)) ||
        !STATES.has(nextState)) {
      throw operationError("Invalid inline storage operation transition.", "N_STORAGE_OPERATION_TRANSITION_INVALID");
    }
    const result = await pool.query(`
      UPDATE native_storage_operations
      SET state=$3, lease_owner=NULL, lease_until=NULL, last_error_code=NULL, updated_at=NOW()
      WHERE operation_id=$1 AND state=ANY($2::varchar[])
        AND (lease_owner IS NULL OR lease_until < NOW())
      RETURNING *
    `, [operationId, expectedStates, nextState]);
    return result.rows[0] || null;
  }

  async function failInline(operationId, expectedStates, errorCode) {
    if (!UUID.test(String(operationId || "")) || !Array.isArray(expectedStates) ||
        !expectedStates.length || !expectedStates.every(state => STATES.has(state))) {
      throw operationError("Invalid inline storage operation failure.", "N_STORAGE_OPERATION_TRANSITION_INVALID");
    }
    const result = await pool.query(`
      UPDATE native_storage_operations
      SET state='failed', lease_owner=NULL, lease_until=NULL,
          last_error_code=$3, updated_at=NOW()
      WHERE operation_id=$1 AND state=ANY($2::varchar[])
        AND (lease_owner IS NULL OR lease_until < NOW())
      RETURNING *
    `, [operationId, expectedStates, String(errorCode || "N_STORAGE_OPERATION_FAILED").slice(0,80)]);
    return result.rows[0] || null;
  }

  async function release(operationId, workerId, errorCode) {
    const result = await pool.query(`
      UPDATE native_storage_operations
      SET lease_owner=NULL, lease_until=NULL, last_error_code=$3, updated_at=NOW()
      WHERE operation_id=$1 AND lease_owner=$2
      RETURNING operation_id
    `, [operationId, workerId, String(errorCode || "N_STORAGE_RECOVERY_RETRY").slice(0,80)]);
    return result.rowCount === 1;
  }

  return Object.freeze({ create, transition, reserveInline, renewLease, completeInline, failInline, claim, release });
}

function createNativeStorageRecoveryWorker({ operations, handlers, workerId = "n-storage-recovery", batchSize = 25 } = {}) {
  if (!operations || typeof operations.claim !== "function" || typeof operations.transition !== "function" ||
      typeof operations.release !== "function" || typeof operations.renewLease !== "function") throw new Error("Recovery worker requires durable operations with lease renewal.");
  if (!handlers || typeof handlers.upload !== "function" || typeof handlers.delete !== "function") {
    throw new Error("Recovery worker requires upload and delete recovery handlers.");
  }
  let running = false;
  async function runOnce() {
    if (running) return { skipped: "already-running", claimed: 0, completed: 0, failed: 0 };
    running = true;
    let completed = 0;
    let failed = 0;
    // A unique token per claim batch prevents stale invocations from reusing a lease.
    const leaseOwner = String(workerId) + ":" + crypto.randomUUID();
    try {
      const claimed = await operations.claim({ workerId: leaseOwner, limit: Math.max(1, Math.min(25, Number(batchSize) || 25)), leaseMs: 300000 });
      const outcomes = await Promise.all(claimed.map(async operation => {
        const owner = operation.lease_owner || leaseOwner;
        try {
          if (operation.operation_type === "upload") {
            await withLeaseHeartbeat(operations, operation.operation_id, owner,
              { leaseMs: 300000, intervalMs: 60000 }, signal => handlers.upload(operation, signal));
            const transitioned = await operations.transition(operation.operation_id, ["pending", "active", "failed"], "completed", owner);
            if (!transitioned) throw operationError("Upload operation state or lease changed.", "N_STORAGE_OPERATION_STATE_CONFLICT");
          } else if (operation.operation_type === "delete") {
            await withLeaseHeartbeat(operations, operation.operation_id, owner,
              { leaseMs: 300000, intervalMs: 60000 }, signal => handlers.delete(operation, signal));
            const transitioned = await operations.transition(operation.operation_id, ["deleting", "active", "failed"], "completed", owner);
            if (!transitioned) throw operationError("Delete operation state or lease changed.", "N_STORAGE_OPERATION_STATE_CONFLICT");
          } else {
            throw operationError("Unknown storage recovery operation.", "N_STORAGE_OPERATION_UNKNOWN");
          }
          return true;
        } catch (error) {
          await operations.release(operation.operation_id, owner, error && error.code);
          return false;
        }
      }));
      completed = outcomes.filter(Boolean).length;
      failed = outcomes.length - completed;
      return { claimed: claimed.length, completed, failed };
    } finally {
      running = false;
    }
  }
  return Object.freeze({ runOnce });
}

module.exports = {
  ensureNativeStorageOperationsSchema,
  createNativeStorageOperationsRepository,
  createNativeStorageRecoveryWorker,
  withLeaseHeartbeat
};
