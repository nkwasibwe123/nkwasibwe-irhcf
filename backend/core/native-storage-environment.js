"use strict";

const path = require("node:path");
const { parseKey } = require("./native-storage-encryption");
const { createNativeStorageRuntime } = require("./native-storage-runtime");

function createNativeStorageKeyProvider({ encodedKeyring = "", encodedKey = "", keyId = "local-v1" } = {}) {
// A keyring keeps old key IDs readable during zero-downtime key rotation.
// The active key ID is used only for new writes; previous IDs remain available
// for decrypting existing objects and backups until an explicit re-encryption.
const keys = Object.create(null);
if (encodedKeyring) {
  let parsed;
  try { parsed = JSON.parse(encodedKeyring); }
  catch {
    const error = new Error("Native storage encryption keyring must be valid JSON.");
    error.code = "N_STORAGE_KEYRING_INVALID";
    throw error;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const error = new Error("Native storage encryption keyring must be an object of key IDs to base64url keys.");
    error.code = "N_STORAGE_KEYRING_INVALID";
    throw error;
  }
  for (const [id, value] of Object.entries(parsed)) {
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(id)) {
      const error = new Error("Native storage keyring contains an invalid key ID.");
      error.code = "N_STORAGE_KEYRING_INVALID";
      throw error;
    }
    keys[id] = parseKey(value);
  }
  if (!Object.prototype.hasOwnProperty.call(keys, keyId)) {
    const error = new Error("The active native storage key ID is missing from the configured keyring.");
    error.code = "N_STORAGE_KEYRING_ACTIVE_KEY_MISSING";
    throw error;
  }
} else {
  // Backwards-compatible single-key mode. Rotating this key requires a keyring
  // so old data remains decryptable.
  keys[keyId] = parseKey(encodedKey);
}
  return id => {
    const key = keys[String(id || "")];
    if (!key) {
      const error = new Error("The requested native storage encryption key ID is unavailable.");
      error.code = "N_STORAGE_KEY_NOT_FOUND";
      throw error;
    }
    return key;
  };
}

function createNativeStorageRuntimeFromEnvironment({ pool, env = process.env } = {}) {
  const enabled = String(env.IRHCF_NATIVE_STORAGE_ENABLED || "").trim().toLowerCase() === "true";
  if (!enabled) return null;

  const rootDir = String(env.IRHCF_NATIVE_STORAGE_DIR || "").trim();
  const encodedKey = String(env.IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY || "").trim();
  const encodedKeyring = String(env.IRHCF_NATIVE_STORAGE_ENCRYPTION_KEYS || "").trim();
  const backupRoot = String(env.IRHCF_NATIVE_STORAGE_BACKUP_DIR || "").trim();
  const keyId = String(env.IRHCF_NATIVE_STORAGE_KEY_ID || "local-v1").trim();
  const backupIntervalMs = Number(env.IRHCF_NATIVE_STORAGE_BACKUP_INTERVAL_MS || 0);
  const backupKeepLast = Number(env.IRHCF_NATIVE_STORAGE_BACKUP_KEEP_LAST || 3);
  const backupMaxBackups = Number(env.IRHCF_NATIVE_STORAGE_BACKUP_MAX_BACKUPS || 10);
  const backupMaxAgeMs = Number(env.IRHCF_NATIVE_STORAGE_BACKUP_MAX_AGE_MS || 30 * 24 * 60 * 60 * 1000);
  const keyRotationIntervalMs = Number(env.IRHCF_NATIVE_STORAGE_KEY_ROTATION_INTERVAL_MS || 0);
  const keyRotationBatchSize = Number(env.IRHCF_NATIVE_STORAGE_KEY_ROTATION_BATCH_SIZE || 10);

  if (!path.isAbsolute(rootDir)) {
    const error = new Error("Enabled native storage requires an absolute IRHCF_NATIVE_STORAGE_DIR.");
    error.code = "N_STORAGE_ROOT_REQUIRED";
    throw error;
  }
  if (backupIntervalMs > 0 && !backupRoot) {
    const error = new Error("Scheduled native storage backups require IRHCF_NATIVE_STORAGE_BACKUP_DIR.");
    error.code = "N_STORAGE_BACKUP_ROOT_REQUIRED";
    throw error;
  }
  if (backupIntervalMs !== 0 && (!Number.isSafeInteger(backupIntervalMs) || backupIntervalMs < 60000)) {
    const error = new Error("Native storage backup interval must be zero or at least 60000 milliseconds.");
    error.code = "N_STORAGE_BACKUP_INTERVAL_INVALID";
    throw error;
  }
  if (keyRotationIntervalMs !== 0 && (!Number.isSafeInteger(keyRotationIntervalMs) || keyRotationIntervalMs < 60000)) {
    const error = new Error("Native storage key rotation interval must be zero or at least 60000 milliseconds.");
    error.code = "N_STORAGE_ROTATION_INTERVAL_INVALID";
    throw error;
  }
  if (!Number.isSafeInteger(keyRotationBatchSize) || keyRotationBatchSize < 1 || keyRotationBatchSize > 25) {
    const error = new Error("Native storage key rotation batch size must be between 1 and 25.");
    error.code = "N_STORAGE_ROTATION_BATCH_INVALID";
    throw error;
  }
  if (backupRoot && !path.isAbsolute(backupRoot)) {
    const error = new Error("Native storage backup directory must be an absolute path.");
    error.code = "N_STORAGE_BACKUP_ROOT_INVALID";
    throw error;
  }

  const keyProvider = createNativeStorageKeyProvider({ encodedKeyring, encodedKey, keyId });

  return createNativeStorageRuntime({
    pool,
    rootDir,
    backupRoot: backupRoot || null,
    keyProvider,
    keyId,
    backupIntervalMs,
    backupKeepLast,
    backupMaxBackups,
    backupMaxAgeMs,
    keyRotationIntervalMs,
    keyRotationBatchSize
  });
}

module.exports = { createNativeStorageRuntimeFromEnvironment, createNativeStorageKeyProvider };
