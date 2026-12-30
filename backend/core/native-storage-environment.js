"use strict";

const path = require("node:path");
const { parseKey } = require("./native-storage-encryption");
const { createNativeStorageRuntime } = require("./native-storage-runtime");

function createNativeStorageRuntimeFromEnvironment({ pool, env = process.env } = {}) {
  const enabled = String(env.IRHCF_NATIVE_STORAGE_ENABLED || "").trim().toLowerCase() === "true";
  if (!enabled) return null;

  const rootDir = String(env.IRHCF_NATIVE_STORAGE_DIR || "").trim();
  const encodedKey = String(env.IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY || "").trim();
  const backupRoot = String(env.IRHCF_NATIVE_STORAGE_BACKUP_DIR || "").trim();
  const keyId = String(env.IRHCF_NATIVE_STORAGE_KEY_ID || "local-v1").trim();

  if (!path.isAbsolute(rootDir)) {
    const error = new Error("Enabled native storage requires an absolute IRHCF_NATIVE_STORAGE_DIR.");
    error.code = "N_STORAGE_ROOT_REQUIRED";
    throw error;
  }
  if (backupRoot && !path.isAbsolute(backupRoot)) {
    const error = new Error("Native storage backup directory must be an absolute path.");
    error.code = "N_STORAGE_BACKUP_ROOT_INVALID";
    throw error;
  }

  // Validate the configured key at startup without logging or exposing it.
  const key = parseKey(encodedKey);
  return createNativeStorageRuntime({
    pool,
    rootDir,
    backupRoot: backupRoot || null,
    keyProvider: () => key,
    keyId
  });
}

module.exports = { createNativeStorageRuntimeFromEnvironment };
