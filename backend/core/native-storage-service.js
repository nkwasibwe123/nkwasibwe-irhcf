"use strict";

const crypto = require("node:crypto");
const { validateUserId } = require("./native-storage-metadata");
const { withLeaseHeartbeat } = require("./native-storage-operations");

function storageServiceError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function createNativeStorageService({ encryptedStorage, metadata, operations, snapshotLock = null } = {}) {
  if (!encryptedStorage || !["put", "get", "list", "remove"].every(name => typeof encryptedStorage[name] === "function")) {
    throw new Error("Native storage service requires encrypted file storage.");
  }
  if (!metadata || !["create", "get", "list", "listByKeyId", "markDeleted", "markDeletedWithOperationLease", "updateEncryptionGeneration", "usage"].every(name => typeof metadata[name] === "function")) {
    throw new Error("Native storage service requires PostgreSQL metadata.");
  }

  if (!operations || !["create", "reserveInline", "renewLease", "transition"].every(name => typeof operations[name] === "function")) {
    throw new Error("Native storage service requires durable operation ledger transitions.");
  }

  const userLocks = new Map();
  const withMutationLock = task => snapshotLock && typeof snapshotLock.withMutationLock === "function"
    ? snapshotLock.withMutationLock(task) : task();

  async function withUserLock(userId, operation) {
    const key = String(validateUserId(userId));
    const previous = userLocks.get(key) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    const queued = previous.then(() => current);
    userLocks.set(key, queued);
    await previous;
    try {
      return await operation(key);
    } finally {
      release();
      if (userLocks.get(key) === queued) userLocks.delete(key);
    }
  }

  function publicObject(row) {
    return {
      id: row.id,
      storageKey: row.storage_key || row.id,
      name: row.display_name,
      contentType: row.content_type,
      bytes: Number(row.logical_bytes),
      storedBytes: Number(row.stored_bytes),
      encrypted: row.encrypted === true,
      keyId: row.key_id,
      createdAt: row.created_at
    };
  }

  async function put(userId, input = {}) {
    return withMutationLock(() => withUserLock(userId, async owner => {
      const objectId = crypto.randomUUID();
      const operationId = crypto.randomUUID();
      const leaseOwner = "inline-upload:" + crypto.randomUUID();
      const operation = await operations.create({
        operationId, userId: Number(owner), objectId, operationType: "upload", leaseOwner
      });
      const reservation = operation && await operations.reserveInline(operation.operation_id, leaseOwner);
      if (!reservation || reservation.state !== "pending") {
        throw storageServiceError("Upload operation could not be reserved safely.", "N_STORAGE_OPERATION_RESERVATION_FAILED");
      }
      let saved = null;
      let metadataRow = null;
      try {
        // The stable object ID is recorded durably before ciphertext is written.
        const row = await withLeaseHeartbeat(operations, operation.operation_id, leaseOwner,
          { leaseMs: 300000, intervalMs: 60000 }, async signal => {
            const storageKey = reservation.storage_key || operationId;
            saved = await encryptedStorage.put(owner, { ...input, id: objectId, storageKey });
            if (signal.aborted) throw signal.reason;
            return metadata.create({
              userId: Number(owner),
              id: saved.id,
              name: saved.name,
              contentType: saved.contentType,
              logicalBytes: saved.bytes,
              storedBytes: saved.storedBytes,
              sha256: saved.sha256,
              keyId: saved.keyId,
              storageKey: saved.storageKey || storageKey,
              operationId: operation.operation_id,
              leaseOwner
            });
          });
        if (!row) throw storageServiceError("Storage metadata could not be committed.", "N_STORAGE_METADATA_COMMIT_FAILED");
        metadataRow = row;
        const completed = await operations.transition(operation.operation_id, ["pending"], "completed", leaseOwner);
        if (!completed) {
          throw storageServiceError("Upload ledger could not be finalized.", "N_STORAGE_OPERATION_STATE_CONFLICT");
        }
        return publicObject(row);
      } catch (error) {
        // Only the current lease owner may compensate. If the lease expired,
        // leave the durable intent and any blob/metadata for the recovery worker.
        const stillOwnsLease = await operations.renewLease(operation.operation_id, leaseOwner, 300000).catch(() => false);
        if (stillOwnsLease) {
          if (metadataRow) await metadata.markDeleted(Number(owner), objectId).catch(() => {});
          if (saved) await encryptedStorage.remove(owner, saved.id, saved.storageKey || objectId).catch(() => {});
          await operations.transition(operation.operation_id, ["pending"], "failed", leaseOwner, error && error.code).catch(() => {});
        }
        throw error;
      }
    }));
  }

  async function get(userId, objectId) {
    const owner = String(validateUserId(userId));
    const row = await metadata.get(Number(owner), objectId);
    if (!row) return null;
    const stored = await encryptedStorage.get(owner, objectId, row.storage_key || objectId);
    if (!stored) {
      throw storageServiceError("Metadata exists but encrypted content is missing.", "N_STORAGE_INTEGRITY_FAILED");
    }
    if (stored.metadata.sha256 !== row.sha256 ||
        Number(stored.metadata.originalBytes) !== Number(row.logical_bytes) ||
        Number(stored.metadata.storedBytes) !== Number(row.stored_bytes) ||
        stored.metadata.keyId !== row.key_id) {
      throw storageServiceError("Encrypted content does not match authoritative metadata.", "N_STORAGE_INTEGRITY_FAILED");
    }
    return { metadata: publicObject(row), data: stored.data };
  }

  async function list(userId, options = {}) {
    const owner = String(validateUserId(userId));
    const rows = await metadata.list(Number(owner), options);
    return rows.map(publicObject);
  }

  async function remove(userId, objectId) {
    return withMutationLock(() => withUserLock(userId, async owner => {
      const row = await metadata.get(Number(owner), objectId);
      if (!row) return false;
      const leaseOwner = "inline-delete:" + crypto.randomUUID();
      const operation = await operations.create({
        operationId: crypto.randomUUID(), userId: Number(owner),
        objectId: String(objectId), operationType: "delete", leaseOwner
      });
      const reservation = operation && await operations.reserveInline(operation.operation_id, leaseOwner);
      if (!reservation || !["deleting", "failed"].includes(reservation.state)) {
        if (operation && operation.state === "completed") return true;
        throw storageServiceError("Delete operation could not be reserved safely.", "N_STORAGE_OPERATION_RESERVATION_FAILED");
      }
      try {
        // Durable delete intent is recorded before metadata is hidden or blob removed.
        const marked = await withLeaseHeartbeat(operations, operation.operation_id, leaseOwner,
          { leaseMs: 300000, intervalMs: 60000 }, async signal => {
            if (signal.aborted) throw signal.reason;
            const tombstone = await metadata.markDeletedWithOperationLease({
              userId: Number(owner),
              objectId: String(objectId),
              operationId: operation.operation_id,
              leaseOwner
            });
            if (tombstone) {
              // Delete only the immutable generation fixed by the committed tombstone.
              await encryptedStorage.remove(owner, objectId, tombstone.storage_key || row.storage_key || objectId);
            }
            return tombstone;
          });
        if (!marked) {
          const finalized = await operations.transition(operation.operation_id, [reservation.state], "completed", leaseOwner);
          if (!finalized) throw storageServiceError("Delete ledger could not be finalized.", "N_STORAGE_OPERATION_STATE_CONFLICT");
          return true;
        }
        const completed = await operations.transition(operation.operation_id, [reservation.state], "completed", leaseOwner);
        if (!completed) throw storageServiceError("Delete ledger could not be finalized.", "N_STORAGE_OPERATION_STATE_CONFLICT");
        return true;
      } catch (error) {
        await operations.transition(operation.operation_id, ["deleting", "failed"], "failed", leaseOwner, error && error.code).catch(() => {});
        throw error;
      }
    }));
  }

  function createRecoveryHandlers() {
    return Object.freeze({
      async upload(operation, signal = new AbortController().signal) {
        return withMutationLock(async () => {
        if (signal.aborted) throw signal.reason;
        const owner = String(validateUserId(operation.user_id));
        const objectId = String(operation.object_id);
        let storageKey = operation.storage_key || operation.operation_id || objectId;
        let stored = await encryptedStorage.get(owner, objectId, storageKey);
        // Older ledger rows wrote blobs under the logical object ID. Keep a
        // bounded compatibility read so upgrades can recover those in-flight uploads.
        if (!stored && storageKey !== objectId) {
          storageKey = objectId;
          stored = await encryptedStorage.get(owner, objectId, storageKey);
        }
        if (!stored) {
          throw storageServiceError("Pending upload has no encrypted blob to recover.", "N_STORAGE_RECOVERY_BLOB_MISSING");
        }
        const existing = await metadata.get(Number(owner), objectId);
        if (existing) return existing;
        if (signal.aborted) throw signal.reason;
        const item = stored.metadata || {};
        const row = await metadata.create({
          userId: Number(owner),
          id: objectId,
          name: item.name,
          contentType: item.contentType,
          logicalBytes: Number(item.originalBytes),
          storedBytes: Number(item.storedBytes),
          sha256: item.sha256,
          keyId: item.keyId,
          storageKey,
          operationId: operation.operation_id || null,
          leaseOwner: operation.lease_owner || null
        });
        if (!row) throw storageServiceError("Recovered upload metadata could not be committed.", "N_STORAGE_METADATA_COMMIT_FAILED");
        return row;
        });
      },
      async delete(operation, signal = new AbortController().signal) {
        return withMutationLock(async () => {
        if (signal.aborted) throw signal.reason;
        const owner = String(validateUserId(operation.user_id));
        const objectId = String(operation.object_id);
        const row = typeof metadata.getIncludingDeleted === "function"
          ? await metadata.getIncludingDeleted(Number(owner), objectId)
          : await metadata.get(Number(owner), objectId);
        const operationId = String(operation.operation_id || "");
        const leaseOwner = String(operation.lease_owner || "");
        const tombstone = await metadata.markDeletedWithOperationLease({
          userId: Number(owner), objectId, operationId, leaseOwner
        });
        const target = tombstone || row;
        if (target) await encryptedStorage.remove(owner, objectId, target.storage_key || objectId);
        return true;
        });
      }
    });
  }

  async function rotateEncryptionKey(userId, objectId, targetKeyId = encryptedStorage.activeKeyId) {
    return withMutationLock(() => withUserLock(userId, async owner => {
      const row = await metadata.get(Number(owner), objectId);
      if (!row) return { rotated: false, reason: "not_found" };
      const oldStorageKey = String(row.storage_key || row.id);
      const oldKeyId = String(row.key_id || "");
      const nextKeyId = String(targetKeyId || "");
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(nextKeyId)) {
        throw storageServiceError("Invalid target encryption key identifier.", "N_STORAGE_KEY_ID_INVALID");
      }
      if (oldKeyId === nextKeyId) return { rotated: false, reason: "already_on_target_key", keyId: oldKeyId };
      const stored = await encryptedStorage.get(owner, row.id, oldStorageKey);
      if (!stored) {
        throw storageServiceError("Cannot rotate an object whose encrypted generation is missing.", "N_STORAGE_INTEGRITY_FAILED");
      }
      if (stored.metadata.sha256 !== row.sha256 ||
          Number(stored.metadata.originalBytes) !== Number(row.logical_bytes) ||
          Number(stored.metadata.storedBytes) !== Number(row.stored_bytes) ||
          stored.metadata.keyId !== oldKeyId) {
        throw storageServiceError("Cannot rotate an object whose current generation fails integrity checks.", "N_STORAGE_INTEGRITY_FAILED");
      }
      const nextStorageKey = crypto.randomUUID();
      const next = await encryptedStorage.put(owner, {
        id: row.id,
        storageKey: nextStorageKey,
        name: row.display_name,
        contentType: row.content_type,
        data: stored.data,
        keyId: nextKeyId
      });
      const verified = await encryptedStorage.get(owner, row.id, nextStorageKey);
      if (!verified || !verified.data.equals(stored.data) ||
          verified.metadata.keyId !== nextKeyId) {
        // Never delete the previous generation if verification of the new one fails.
        throw storageServiceError("New encryption generation failed verification; previous generation was preserved.", "N_STORAGE_ROTATION_VERIFY_FAILED");
      }
      let updated;
      try {
        updated = await metadata.updateEncryptionGeneration({
          userId: Number(owner),
          objectId: row.id,
          expectedStorageKey: oldStorageKey,
          storageKey: nextStorageKey,
          keyId: next.keyId,
          storedBytes: next.storedBytes,
          sha256: next.sha256
        });
      } catch (error) {
        // A quota rejection is a known rolled-back transaction, so the new
        // generation is definitely unreferenced and safe to remove. Unknown
        // commit outcomes deliberately preserve both generations.
        if (error?.code === "N_STORAGE_QUOTA_EXCEEDED") {
          await encryptedStorage.remove(owner, row.id, nextStorageKey).catch(() => {});
        }
        throw error;
      }
      if (!updated) {
        await encryptedStorage.remove(owner, row.id, nextStorageKey).catch(() => {});
        return { rotated: false, reason: "metadata_generation_changed" };
      }
      // The metadata commit is authoritative. If cleanup fails, retain the old
      // immutable generation as an orphan for later, separately fenced cleanup.
      let oldGenerationRemoved = false;
      try {
        oldGenerationRemoved = await encryptedStorage.remove(owner, row.id, oldStorageKey);
      } catch {
        oldGenerationRemoved = false;
      }
      return {
        rotated: true,
        id: row.id,
        previousKeyId: oldKeyId,
        keyId: updated.key_id,
        storageKey: updated.storage_key,
        oldGenerationRemoved
      };
    }));
  }

  async function rotateEncryptionKeys(userId, sourceKeyId, targetKeyId = encryptedStorage.activeKeyId, {
    limit = 25,
    afterCreatedAt = null,
    afterId = null
  } = {}) {
    const source = String(sourceKeyId || "");
    const target = String(targetKeyId || "");
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(source) ||
        !/^[a-zA-Z0-9_-]{1,40}$/.test(target) || source === target) {
      throw storageServiceError("A distinct valid source and target key ID are required.", "N_STORAGE_KEY_ID_INVALID");
    }
    const pageSize = Math.max(1, Math.min(25, Number(limit) || 25));
    const page = await metadata.listByKeyId(Number(validateUserId(userId)), source, {
      limit: pageSize, afterCreatedAt, afterId
    });
    const results = [];
    for (const row of page.rows) {
      try {
        results.push(await rotateEncryptionKey(userId, row.id, target));
      } catch (error) {
        results.push({
          rotated: false,
          id: row.id,
          reason: "rotation_failed",
          errorCode: String(error?.code || "N_STORAGE_ROTATION_FAILED")
        });
      }
    }
    const last = page.rows[page.rows.length - 1];
    return {
      sourceKeyId: source,
      targetKeyId: target,
      scanned: page.rows.length,
      rotated: results.filter(item => item.rotated).length,
      skipped: results.filter(item => !item.rotated && item.reason !== "rotation_failed").length,
      failed: results.filter(item => item.reason === "rotation_failed").length,
      hasMore: page.hasMore,
      nextCursor: last ? { afterCreatedAt: last.created_at, afterId: last.id } : null,
      results
    };
  }

  async function usage(userId) {
    const owner = String(validateUserId(userId));
    return metadata.usage(Number(owner));
  }

  async function reconcile(userId, { limit = 100 } = {}) {
    return withMutationLock(() => withUserLock(userId, async owner => {
      const batchLimit = Math.max(1, Math.min(500, Number(limit) || 100));
      const [rows, blobs] = await Promise.all([
        metadata.list(Number(owner), { limit: 200 }),
        encryptedStorage.list(owner)
      ]);
      // The metadata repository intentionally caps pages at 200. Never infer that
      // rows beyond a truncated page are orphans; defer cleanup until a cursor-based
      // full scan is available.
      if (rows.length >= 200) {
        return { examined: blobs.length, removedOrphans: 0, missingObjects: [], skipped: "metadata-scan-limit" };
      }
      const activeKeys = new Set(rows.map(row => String(row.storage_key || row.id)));
      const orphanCandidates = blobs.filter(item => !activeKeys.has(String(item.storageKey || item.id)))
        .slice(0, batchLimit).map(item => ({ id: String(item.id), storageKey: String(item.storageKey || item.id) }));
      // A physical blob may belong to an upload whose metadata transaction has
      // not committed yet. Until the ledger exposes a lease-aware reference scan,
      // reconciliation must never delete an unreferenced generation.
      const blobKeys = new Set(blobs.map(item => String(item.storageKey || item.id)));
      const missingIds = rows.filter(row => !blobKeys.has(String(row.storage_key || row.id))).map(row => String(row.id));
      return {
        examined: blobs.length,
        removedOrphans: 0,
        orphanCandidates: orphanCandidates.length,
        missingObjects: missingIds,
        ...(orphanCandidates.length ? { skipped: "orphan-cleanup-requires-operation-fencing" } : {})
      };
    }));
  }

  return Object.freeze({ put, get, list, remove, usage, reconcile, rotateEncryptionKey, rotateEncryptionKeys, createRecoveryHandlers });
}

module.exports = { createNativeStorageService };
