"use strict";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const OPERATION_TYPES = new Set(["upload", "delete"]);
const OPERATION_STATES = new Set(["pending", "active", "deleting", "failed", "completed", "dead"]);
const ROTATION_STATES = new Set(["queued", "running", "failed", "completed"]);

function databaseBackupError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isValidTimestamp(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime());
  if (typeof value !== "string" && typeof value !== "number") return false;
  if (value === "") return false;
  return Number.isFinite(Date.parse(value));
}

function validateSnapshot(snapshot) {
  if (!snapshot || snapshot.format !== "NKWASIBWE_IRHCF_STORAGE_METADATA" ||
      ![2, 3, 4].includes(snapshot.version) || !Array.isArray(snapshot.rows) ||
      !Array.isArray(snapshot.operations) ||
      (snapshot.version >= 4 && (!Array.isArray(snapshot.rotationJobs) || snapshot.rotationJobCount !== snapshot.rotationJobs.length)) ||
      snapshot.rowCount !== snapshot.rows.length ||
      snapshot.operationCount !== snapshot.operations.length ||
      snapshot.rows.length > 100000 || snapshot.operations.length > 100000 ||
      (snapshot.rotationJobs?.length || 0) > 100000) {
    throw databaseBackupError("Storage metadata snapshot is invalid.", "N_STORAGE_DB_BACKUP_INVALID");
  }
  const seen = new Set();
  const storageKeys = new Set();
  for (const row of snapshot.rows) {
    const id = String(row?.id || "");
    const userId = Number(row?.user_id);
    const storageKey = String(row?.storage_key || (snapshot.version === 2 ? id : ""));
    if (!UUID.test(id) || !UUID.test(storageKey) || !Number.isSafeInteger(userId) || userId <= 0 ||
        typeof row.display_name !== "string" || typeof row.content_type !== "string" ||
        !Number.isSafeInteger(Number(row.logical_bytes)) || Number(row.logical_bytes) <= 0 ||
        !Number.isSafeInteger(Number(row.stored_bytes)) || Number(row.stored_bytes) <= 0 ||
        !SHA256.test(String(row.sha256 || "")) || row.encrypted !== true ||
        !/^[a-zA-Z0-9_-]{1,40}$/.test(String(row.key_id || "")) ||
        !isValidTimestamp(row.created_at) ||
        (row.deleted_at !== null && row.deleted_at !== undefined && !isValidTimestamp(row.deleted_at))) {
      throw databaseBackupError("Storage metadata snapshot contains an invalid row.", "N_STORAGE_DB_BACKUP_INVALID");
    }
    const storageKeyIdentity = userId + ":" + storageKey;
    if (seen.has(id) || storageKeys.has(storageKeyIdentity)) {
      throw databaseBackupError("Storage metadata snapshot contains duplicate object or physical storage keys.", "N_STORAGE_DB_BACKUP_INVALID");
    }
    seen.add(id);
    storageKeys.add(storageKeyIdentity);
  }

  const operationIds = new Set();
  const operationKeys = new Set();
  for (const operation of snapshot.operations) {
    const id = String(operation?.operation_id || "");
    const userId = Number(operation?.user_id);
    const objectId = String(operation?.object_id || "");
    const attempts = Number(operation?.attempts);
    const maxAttempts = Number(operation?.max_attempts);
    const leaseOwner = operation?.lease_owner ?? null;
    const leaseUntil = operation?.lease_until ?? null;
    const lastErrorCode = operation?.last_error_code ?? null;
    if (!UUID.test(id) || !UUID.test(objectId) ||
        !Number.isSafeInteger(userId) || userId <= 0 ||
        !OPERATION_TYPES.has(operation.operation_type) || !OPERATION_STATES.has(operation.state) ||
        !Number.isSafeInteger(attempts) || attempts < 0 ||
        !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 1000 ||
        (leaseOwner !== null && (typeof leaseOwner !== "string" || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(leaseOwner))) ||
        (leaseUntil !== null && !isValidTimestamp(leaseUntil)) ||
        (operation.storage_key != null && !UUID.test(String(operation.storage_key))) ||
        (lastErrorCode !== null && (typeof lastErrorCode !== "string" || lastErrorCode.length > 80)) ||
        !isValidTimestamp(operation.created_at) || !isValidTimestamp(operation.updated_at)) {
      throw databaseBackupError("Storage metadata snapshot contains an invalid operation.", "N_STORAGE_DB_BACKUP_INVALID");
    }
    const key = userId + ":" + objectId + ":" + operation.operation_type;
    if (operationIds.has(id) || operationKeys.has(key)) {
      throw databaseBackupError("Storage metadata snapshot contains duplicate operations.", "N_STORAGE_DB_BACKUP_INVALID");
    }
    operationIds.add(id);
    operationKeys.add(key);
  }
  const rotationJobs = snapshot.rotationJobs || [];
  const rotationIds = new Set();
  const rotationKeys = new Set();
  for (const job of rotationJobs) {
    const id = String(job?.job_id || "");
    const userId = Number(job?.user_id);
    const sourceKeyId = String(job?.source_key_id || "");
    const targetKeyId = String(job?.target_key_id || "");
    const attempts = Number(job?.attempts);
    const maxAttempts = Number(job?.max_attempts);
    const scanned = Number(job?.scanned);
    const rotated = Number(job?.rotated);
    const failed = Number(job?.failed);
    const cursorCreatedAt = job?.cursor_created_at ?? null;
    const cursorObjectId = job?.cursor_object_id ?? null;
    const leaseOwner = job?.lease_owner ?? null;
    const leaseUntil = job?.lease_until ?? null;
    const lastErrorCode = job?.last_error_code ?? null;
    const completedAt = job?.completed_at ?? null;
    if (!UUID.test(id) || !Number.isSafeInteger(userId) || userId <= 0 ||
        !/^[a-zA-Z0-9_-]{1,40}$/.test(sourceKeyId) ||
        !/^[a-zA-Z0-9_-]{1,40}$/.test(targetKeyId) || sourceKeyId === targetKeyId ||
        !ROTATION_STATES.has(job.state) ||
        !Number.isSafeInteger(attempts) || attempts < 0 ||
        !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 50 || attempts > maxAttempts ||
        ![scanned, rotated, failed].every(value => Number.isSafeInteger(value) && value >= 0) ||
        rotated + failed > scanned ||
        ((cursorCreatedAt === null) !== (cursorObjectId === null)) ||
        (cursorCreatedAt !== null && !isValidTimestamp(cursorCreatedAt)) ||
        (cursorObjectId !== null && !UUID.test(String(cursorObjectId))) ||
        (leaseOwner !== null && (typeof leaseOwner !== "string" || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(leaseOwner))) ||
        (leaseUntil !== null && !isValidTimestamp(leaseUntil)) ||
        (lastErrorCode !== null && (typeof lastErrorCode !== "string" || lastErrorCode.length > 80)) ||
        !isValidTimestamp(job.created_at) || !isValidTimestamp(job.updated_at) ||
        (completedAt !== null && !isValidTimestamp(completedAt))) {
      throw databaseBackupError("Storage metadata snapshot contains an invalid key rotation job.", "N_STORAGE_DB_BACKUP_INVALID");
    }
    const key = userId + ":" + sourceKeyId + ":" + targetKeyId;
    if (rotationIds.has(id) || rotationKeys.has(key)) {
      throw databaseBackupError("Storage metadata snapshot contains duplicate key rotation jobs.", "N_STORAGE_DB_BACKUP_INVALID");
    }
    rotationIds.add(id);
    rotationKeys.add(key);
  }
  return snapshot;
}

function createNativeStorageDatabaseBackup({ pool } = {}) {
  if (!pool || typeof pool.connect !== "function") {
    throw new Error("Native storage database backup requires a PostgreSQL pool.");
  }

  async function snapshot() {
    const client = await pool.connect();
    let began = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      began = true;
      const result = await client.query(`
        SELECT id,user_id,display_name,content_type,logical_bytes,stored_bytes,
          sha256,encrypted,key_id,storage_key,created_at,deleted_at
        FROM native_storage_objects
        ORDER BY user_id,id
      `);
      const operationsResult = await client.query(`
        SELECT operation_id,user_id,object_id,storage_key,operation_type,state,attempts,max_attempts,
          lease_owner,lease_until,last_error_code,created_at,updated_at
        FROM native_storage_operations
        ORDER BY user_id,operation_id
      `);
      const rotationJobsResult = await client.query(`
        SELECT job_id,user_id,source_key_id,target_key_id,state,cursor_created_at,cursor_object_id,
          scanned,rotated,failed,attempts,max_attempts,lease_owner,lease_until,last_error_code,
          created_at,updated_at,completed_at
        FROM native_storage_key_rotation_jobs
        ORDER BY user_id,created_at,job_id
      `);
      const rows = result.rows || [];
      const operations = operationsResult.rows || [];
      const rotationJobs = rotationJobsResult.rows || [];
      const value = {
        format: "NKWASIBWE_IRHCF_STORAGE_METADATA",
        version: 4,
        createdAt: new Date().toISOString(),
        rowCount: rows.length,
        operationCount: operations.length,
        rotationJobCount: rotationJobs.length,
        rows,
        operations,
        rotationJobs
      };
      validateSnapshot(value);
      await client.query("COMMIT");
      began = false;
      return value;
    } catch (error) {
      if (began) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function restore(snapshotValue) {
    const value = validateSnapshot(snapshotValue);
    const client = await pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      await client.query("LOCK TABLE native_storage_objects, native_storage_operations, native_storage_key_rotation_jobs IN SHARE ROW EXCLUSIVE MODE");
      const existing = await client.query(`
        SELECT
          (SELECT COUNT(*) FROM native_storage_objects)::bigint AS object_count,
          (SELECT COUNT(*) FROM native_storage_operations)::bigint AS operation_count,
          (SELECT COUNT(*) FROM native_storage_key_rotation_jobs)::bigint AS rotation_job_count
      `);
      if (Number(existing.rows?.[0]?.object_count || 0) !== 0 ||
          Number(existing.rows?.[0]?.operation_count || 0) !== 0 ||
          Number(existing.rows?.[0]?.rotation_job_count || 0) !== 0) {
        throw databaseBackupError("Storage metadata restore requires empty metadata and operation tables.", "N_STORAGE_DB_RESTORE_TARGET_NOT_EMPTY");
      }
      for (const row of value.rows) {
        await client.query(`
          INSERT INTO native_storage_objects
            (id,user_id,display_name,content_type,logical_bytes,stored_bytes,
             sha256,encrypted,key_id,storage_key,created_at,deleted_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE,$8,$9,$10,$11)
        `, [row.id, row.user_id, row.display_name, row.content_type,
          row.logical_bytes, row.stored_bytes, row.sha256, row.key_id,
          row.storage_key || row.id, row.created_at, row.deleted_at ?? null]);
      }
      for (const operation of value.operations) {
        await client.query(`
          INSERT INTO native_storage_operations
            (operation_id,user_id,object_id,storage_key,operation_type,state,attempts,max_attempts,
             lease_owner,lease_until,last_error_code,created_at,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        `, [operation.operation_id, operation.user_id, operation.object_id, operation.storage_key ?? null,
          operation.operation_type, operation.state, operation.attempts,
          operation.max_attempts, null,
          null, operation.last_error_code ?? null,
          operation.created_at, operation.updated_at]);
      }
      for (const job of value.rotationJobs || []) {
        const restoredState = job.state === "running"
          ? (Number(job.attempts) >= Number(job.max_attempts) ? "failed" : "queued")
          : job.state;
        await client.query(`
          INSERT INTO native_storage_key_rotation_jobs
            (job_id,user_id,source_key_id,target_key_id,state,cursor_created_at,cursor_object_id,
             scanned,rotated,failed,attempts,max_attempts,lease_owner,lease_until,last_error_code,
             created_at,updated_at,completed_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NULL,NULL,$13,$14,$15,$16)
        `, [job.job_id, job.user_id, job.source_key_id, job.target_key_id, restoredState,
          job.cursor_created_at ?? null, job.cursor_object_id ?? null,
          job.scanned, job.rotated, job.failed, job.attempts, job.max_attempts,
          job.last_error_code ?? null, job.created_at, job.updated_at, job.completed_at ?? null]);
      }
      await client.query("COMMIT");
      began = false;
      return {
        restoredRows: value.rows.length,
        restoredOperations: value.operations.length,
        restoredRotationJobs: (value.rotationJobs || []).length
      };
    } catch (error) {
      if (began) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({ snapshot, restore });
}

module.exports = { createNativeStorageDatabaseBackup, isValidTimestamp, validateSnapshot };
