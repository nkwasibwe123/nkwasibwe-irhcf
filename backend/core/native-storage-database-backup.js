"use strict";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;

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
      snapshot.version !== 1 || !Array.isArray(snapshot.rows) ||
      snapshot.rowCount !== snapshot.rows.length || snapshot.rows.length > 100000) {
    throw databaseBackupError("Storage metadata snapshot is invalid.", "N_STORAGE_DB_BACKUP_INVALID");
  }
  const seen = new Set();
  for (const row of snapshot.rows) {
    const id = String(row?.id || "");
    const userId = Number(row?.user_id);
    if (!UUID.test(id) || !Number.isSafeInteger(userId) || userId <= 0 ||
        typeof row.display_name !== "string" || typeof row.content_type !== "string" ||
        !Number.isSafeInteger(Number(row.logical_bytes)) || Number(row.logical_bytes) <= 0 ||
        !Number.isSafeInteger(Number(row.stored_bytes)) || Number(row.stored_bytes) <= 0 ||
        !SHA256.test(String(row.sha256 || "")) || row.encrypted !== true ||
        !/^[a-zA-Z0-9_-]{1,40}$/.test(String(row.key_id || "")) ||
        !isValidTimestamp(row.created_at) ||
        (row.deleted_at !== null && row.deleted_at !== undefined && !isValidTimestamp(row.deleted_at))) {
      throw databaseBackupError("Storage metadata snapshot contains an invalid row.", "N_STORAGE_DB_BACKUP_INVALID");
    }
    if (seen.has(id)) throw databaseBackupError("Storage metadata snapshot contains duplicate IDs.", "N_STORAGE_DB_BACKUP_INVALID");
    seen.add(id);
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
          sha256,encrypted,key_id,created_at,deleted_at
        FROM native_storage_objects
        ORDER BY user_id,id
      `);
      const rows = result.rows || [];
      const value = {
        format: "NKWASIBWE_IRHCF_STORAGE_METADATA",
        version: 1,
        createdAt: new Date().toISOString(),
        rowCount: rows.length,
        rows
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
      await client.query("LOCK TABLE native_storage_objects IN SHARE ROW EXCLUSIVE MODE");
      const existing = await client.query(
        "SELECT COUNT(*)::bigint AS count FROM native_storage_objects"
      );
      if (Number(existing.rows?.[0]?.count || 0) !== 0) {
        throw databaseBackupError("Storage metadata restore requires an empty metadata table.", "N_STORAGE_DB_RESTORE_TARGET_NOT_EMPTY");
      }
      for (const row of value.rows) {
        await client.query(`
          INSERT INTO native_storage_objects
            (id,user_id,display_name,content_type,logical_bytes,stored_bytes,
             sha256,encrypted,key_id,created_at,deleted_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE,$8,$9,$10)
        `, [row.id, row.user_id, row.display_name, row.content_type,
          row.logical_bytes, row.stored_bytes, row.sha256, row.key_id,
          row.created_at, row.deleted_at ?? null]);
      }
      await client.query("COMMIT");
      began = false;
      return { restoredRows: value.rows.length };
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
