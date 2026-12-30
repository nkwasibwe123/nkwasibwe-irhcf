"use strict";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const DEFAULT_USER_QUOTA_BYTES = 100 * 1024 * 1024;
const DEFAULT_MAX_FILES_PER_USER = 1000;

function metadataError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validateUserId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw metadataError("A valid account ID is required.", "N_STORAGE_USER_INVALID");
  return id;
}

async function ensureNativeStorageMetadataSchema(pool) {
  if (!pool || typeof pool.query !== "function") throw new Error("Native storage metadata requires a PostgreSQL pool.");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS native_storage_objects (
      id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL,
      content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      logical_bytes BIGINT NOT NULL CHECK (logical_bytes > 0),
      stored_bytes BIGINT NOT NULL CHECK (stored_bytes > 0),
      sha256 CHAR(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
      encrypted BOOLEAN NOT NULL DEFAULT TRUE CHECK (encrypted = TRUE),
      key_id VARCHAR(40) NOT NULL,
      storage_key UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ
    );
    ALTER TABLE native_storage_objects ADD COLUMN IF NOT EXISTS storage_key UUID;
    UPDATE native_storage_objects SET storage_key=id WHERE storage_key IS NULL;
    ALTER TABLE native_storage_objects ALTER COLUMN storage_key SET NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_native_storage_user_storage_key
      ON native_storage_objects(user_id, storage_key);
    CREATE INDEX IF NOT EXISTS idx_native_storage_user_created
      ON native_storage_objects(user_id, created_at DESC, id)
      WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_native_storage_user_usage
      ON native_storage_objects(user_id, stored_bytes)
      WHERE deleted_at IS NULL;
  `);
}

function createNativeStorageMetadataRepository(pool, {
  userQuotaBytes = DEFAULT_USER_QUOTA_BYTES,
  maxFilesPerUser = DEFAULT_MAX_FILES_PER_USER
} = {}) {
  if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
    throw new Error("Native storage metadata repository requires a PostgreSQL pool.");
  }
  const quota = Number(userQuotaBytes);
  const maxFiles = Number(maxFilesPerUser);
  if (!Number.isSafeInteger(quota) || quota < 1 || !Number.isSafeInteger(maxFiles) || maxFiles < 1) {
    throw metadataError("Invalid native storage metadata quotas.", "N_STORAGE_LIMIT_INVALID");
  }

  async function create(input = {}) {
    const userId = validateUserId(input.userId);
    const id = String(input.id || "");
    const logicalBytes = Number(input.logicalBytes);
    const storedBytes = Number(input.storedBytes);
    const digest = String(input.sha256 || "").toLowerCase();
    const keyId = String(input.keyId || "");
    const storageKey = String(input.storageKey || id);
    const operationId = input.operationId == null ? null : String(input.operationId);
    const leaseOwner = input.leaseOwner == null ? null : String(input.leaseOwner);
    if (!UUID.test(id) || !UUID.test(storageKey) ||
        ((operationId === null) !== (leaseOwner === null)) ||
        (operationId !== null && (!UUID.test(operationId) || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(leaseOwner))) ||
        !Number.isSafeInteger(logicalBytes) || logicalBytes < 1 ||
        !Number.isSafeInteger(storedBytes) || storedBytes < 1 || !SHA256.test(digest) ||
        !/^[a-zA-Z0-9_-]{1,40}$/.test(keyId)) {
      throw metadataError("Invalid native storage object metadata.", "N_STORAGE_METADATA_INVALID");
    }

    const client = await pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      if (operationId !== null) {
        const lease = await client.query(`
          SELECT operation_id FROM native_storage_operations
          WHERE operation_id=$1 AND user_id=$2 AND object_id=$3
            AND operation_type='upload' AND state IN ('pending','active','failed')
            AND lease_owner=$4 AND lease_until > NOW()
          FOR UPDATE
        `, [operationId, userId, id, leaseOwner]);
        if (!lease.rows?.[0]) {
          throw metadataError("Upload lease is no longer authoritative.", "N_STORAGE_OPERATION_LEASE_LOST");
        }
      }
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [userId]);
      const usage = await client.query(`
        SELECT COUNT(*)::bigint AS file_count,
          COALESCE(SUM(stored_bytes),0)::bigint AS used_bytes
        FROM native_storage_objects
        WHERE user_id=$1 AND deleted_at IS NULL
      `, [userId]);
      const fileCount = Number(usage.rows[0]?.file_count || 0);
      const usedBytes = Number(usage.rows[0]?.used_bytes || 0);
      if (fileCount >= maxFiles) throw metadataError("User file-count quota has been reached.", "N_STORAGE_FILE_QUOTA");
      if (usedBytes + storedBytes > quota) throw metadataError("User storage quota would be exceeded.", "N_STORAGE_QUOTA_EXCEEDED");

      const inserted = await client.query(`
        INSERT INTO native_storage_objects
          (id,user_id,display_name,content_type,logical_bytes,stored_bytes,sha256,encrypted,key_id,storage_key)
        VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE,$8,$9)
        RETURNING id,user_id,display_name,content_type,logical_bytes,stored_bytes,sha256,encrypted,key_id,storage_key,created_at
      `, [id, userId, String(input.name || "file").slice(0,180),
        String(input.contentType || "application/octet-stream").slice(0,120),
        logicalBytes, storedBytes, digest, keyId, storageKey]);
      await client.query("COMMIT");
      began = false;
      return inserted.rows[0] || null;
    } catch (error) {
      if (began) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function list(userId, { limit = 100, before = null } = {}) {
    const owner = validateUserId(userId);
    const pageSize = Math.max(1, Math.min(200, Number(limit) || 100));
    const result = await pool.query(`
      SELECT id,user_id,display_name,content_type,logical_bytes,stored_bytes,sha256,encrypted,key_id,storage_key,created_at
      FROM native_storage_objects
      WHERE user_id=$1 AND deleted_at IS NULL
        AND ($2::timestamptz IS NULL OR created_at < $2)
      ORDER BY created_at DESC,id DESC LIMIT $3
    `, [owner, before, pageSize]);
    return result.rows;
  }

  async function get(userId, objectId) {
    const owner = validateUserId(userId);
    const id = String(objectId || "");
    if (!UUID.test(id)) throw metadataError("Invalid storage object identifier.", "N_STORAGE_ID_INVALID");
    const result = await pool.query(`
      SELECT id,user_id,display_name,content_type,logical_bytes,stored_bytes,sha256,encrypted,key_id,storage_key,created_at
      FROM native_storage_objects WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL LIMIT 1
    `, [owner, id]);
    return result.rows[0] || null;
  }

  async function getIncludingDeleted(userId, objectId) {
    const owner = validateUserId(userId);
    const id = String(objectId || "");
    if (!UUID.test(id)) throw metadataError("Invalid storage object identifier.", "N_STORAGE_ID_INVALID");
    const result = await pool.query(`
      SELECT id,user_id,display_name,content_type,logical_bytes,stored_bytes,sha256,encrypted,key_id,storage_key,created_at,deleted_at
      FROM native_storage_objects WHERE user_id=$1 AND id=$2 LIMIT 1
    `, [owner, id]);
    return result.rows[0] || null;
  }

  async function markDeleted(userId, objectId) {
    const owner = validateUserId(userId);
    const id = String(objectId || "");
    if (!UUID.test(id)) throw metadataError("Invalid storage object identifier.", "N_STORAGE_ID_INVALID");
    const result = await pool.query(`
      UPDATE native_storage_objects SET deleted_at=NOW()
      WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL RETURNING id
    `, [owner, id]);
    return result.rowCount === 1;
  }

  async function markDeletedWithOperationLease({ userId, objectId, operationId, leaseOwner } = {}) {
    const owner = validateUserId(userId);
    const id = String(objectId || "");
    const opId = String(operationId || "");
    const lease = String(leaseOwner || "");
    if (!UUID.test(id) || !UUID.test(opId) || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(lease)) {
      throw metadataError("Invalid fenced delete request.", "N_STORAGE_OPERATION_INVALID");
    }

    const client = await pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      // Lock and validate the exact live delete lease in the same transaction
      // that tombstones the object. A stale worker cannot hide the object.
      const fenced = await client.query(`
        SELECT operation_id FROM native_storage_operations
        WHERE operation_id=$1 AND user_id=$2 AND object_id=$3
          AND operation_type='delete' AND state IN ('deleting','active','failed')
          AND lease_owner=$4 AND lease_until > NOW()
        FOR UPDATE
      `, [opId, owner, id, lease]);
      if (!fenced.rows?.[0]) {
        throw metadataError("Delete lease is no longer authoritative.", "N_STORAGE_OPERATION_LEASE_LOST");
      }

      const updated = await client.query(`
        UPDATE native_storage_objects SET deleted_at=COALESCE(deleted_at,NOW())
        WHERE user_id=$1 AND id=$2
        RETURNING id,user_id,display_name,content_type,logical_bytes,stored_bytes,
          sha256,encrypted,key_id,storage_key,created_at,deleted_at
      `, [owner, id]);
      await client.query("COMMIT");
      began = false;
      return updated.rows[0] || null;
    } catch (error) {
      if (began) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function listByKeyId(userId, keyId, { limit = 25, afterCreatedAt = null, afterId = null } = {}) {
    const owner = validateUserId(userId);
    const sourceKeyId = String(keyId || "");
    const pageSize = Math.max(1, Math.min(100, Number(limit) || 25));
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(sourceKeyId)) {
      throw metadataError("Invalid encryption key identifier.", "N_STORAGE_KEY_ID_INVALID");
    }
    if ((afterCreatedAt == null) !== (afterId == null) ||
        (afterId != null && !UUID.test(String(afterId)))) {
      throw metadataError("Invalid key rotation cursor.", "N_STORAGE_ROTATION_CURSOR_INVALID");
    }
    const result = await pool.query(`
      SELECT id,user_id,display_name,content_type,logical_bytes,stored_bytes,
        sha256,encrypted,key_id,storage_key,created_at
      FROM native_storage_objects
      WHERE user_id=$1 AND key_id=$2 AND deleted_at IS NULL
        AND ($3::timestamptz IS NULL OR (created_at,id) > ($3::timestamptz,$4::uuid))
      ORDER BY created_at ASC,id ASC
      LIMIT $5
    `, [owner, sourceKeyId, afterCreatedAt, afterId, pageSize + 1]);
    return {
      rows: (result.rows || []).slice(0, pageSize),
      hasMore: (result.rows || []).length > pageSize
    };
  }

  async function updateEncryptionGeneration({ userId, objectId, expectedStorageKey, storageKey, keyId, storedBytes, sha256 } = {}) {
    const owner = validateUserId(userId);
    const id = String(objectId || "");
    const expected = String(expectedStorageKey || "");
    const next = String(storageKey || "");
    const nextKeyId = String(keyId || "");
    const bytes = Number(storedBytes);
    const digest = String(sha256 || "").toLowerCase();
    if (!UUID.test(id) || !UUID.test(expected) || !UUID.test(next) || expected === next ||
        !/^[a-zA-Z0-9_-]{1,40}$/.test(nextKeyId) || !Number.isSafeInteger(bytes) || bytes < 1 || !SHA256.test(digest)) {
      throw metadataError("Invalid encryption generation update.", "N_STORAGE_METADATA_INVALID");
    }
    const client = await pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [owner]);
      const current = await client.query(`
        SELECT stored_bytes FROM native_storage_objects
        WHERE user_id=$1 AND id=$2 AND storage_key=$3 AND deleted_at IS NULL
        FOR UPDATE
      `, [owner, id, expected]);
      if (!current.rows?.[0]) {
        await client.query("COMMIT");
        began = false;
        return null;
      }
      const usage = await client.query(`
        SELECT COALESCE(SUM(stored_bytes),0)::bigint AS used_bytes
        FROM native_storage_objects WHERE user_id=$1 AND deleted_at IS NULL
      `, [owner]);
      const usedBytes = Number(usage.rows?.[0]?.used_bytes || 0);
      const previousBytes = Number(current.rows[0].stored_bytes);
      if (!Number.isSafeInteger(previousBytes) || usedBytes - previousBytes + bytes > quota) {
        throw metadataError("Key rotation would exceed the account storage quota.", "N_STORAGE_QUOTA_EXCEEDED");
      }
      const updated = await client.query(`
        UPDATE native_storage_objects
        SET storage_key=$4, key_id=$5, stored_bytes=$6, sha256=$7
        WHERE user_id=$1 AND id=$2 AND storage_key=$3 AND deleted_at IS NULL
        RETURNING id,user_id,display_name,content_type,logical_bytes,stored_bytes,
          sha256,encrypted,key_id,storage_key,created_at
      `, [owner, id, expected, next, nextKeyId, bytes, digest]);
      await client.query("COMMIT");
      began = false;
      return updated.rows[0] || null;
    } catch (error) {
      if (began) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function keyUsage(userId) {
    const owner = validateUserId(userId);
    const result = await pool.query(`
      SELECT key_id,COUNT(*)::bigint AS object_count,
        COALESCE(SUM(stored_bytes),0)::bigint AS stored_bytes
      FROM native_storage_objects
      WHERE user_id=$1 AND deleted_at IS NULL
      GROUP BY key_id ORDER BY key_id ASC
    `, [owner]);
    return (result.rows || []).map(row => ({
      keyId: String(row.key_id),
      objectCount: Number(row.object_count || 0),
      storedBytes: Number(row.stored_bytes || 0)
    }));
  }

  async function usage(userId) {
    const owner = validateUserId(userId);
    const result = await pool.query(`
      SELECT COUNT(*)::bigint AS file_count,
        COALESCE(SUM(logical_bytes),0)::bigint AS logical_bytes,
        COALESCE(SUM(stored_bytes),0)::bigint AS stored_bytes
      FROM native_storage_objects WHERE user_id=$1 AND deleted_at IS NULL
    `, [owner]);
    const row = result.rows[0] || {};
    return {
      fileCount: Number(row.file_count || 0),
      logicalBytes: Number(row.logical_bytes || 0),
      storedBytes: Number(row.stored_bytes || 0),
      quotaBytes: quota,
      maxFilesPerUser: maxFiles
    };
  }

  return Object.freeze({ create, list, listByKeyId, get, getIncludingDeleted, markDeleted, markDeletedWithOperationLease, updateEncryptionGeneration, keyUsage, usage, limits: Object.freeze({ userQuotaBytes: quota, maxFilesPerUser: maxFiles }) });
}

module.exports = {
  DEFAULT_USER_QUOTA_BYTES,
  DEFAULT_MAX_FILES_PER_USER,
  ensureNativeStorageMetadataSchema,
  createNativeStorageMetadataRepository,
  validateUserId
};
