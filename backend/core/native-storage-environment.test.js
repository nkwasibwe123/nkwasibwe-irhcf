"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeStorageRuntimeFromEnvironment } = require("./native-storage-environment");

const KEY = Buffer.alloc(32, 7).toString("base64url");

function pool() {
  return {
    async query() { return { rows: [] }; },
    async connect() {
      return { async query() { return { rows: [] }; }, release() {} };
    }
  };
}

test("native storage stays disabled unless the explicit enable flag is true", () => {
  assert.equal(createNativeStorageRuntimeFromEnvironment({ pool: pool(), env: {} }), null);
  assert.equal(createNativeStorageRuntimeFromEnvironment({
    pool: pool(), env: { IRHCF_NATIVE_STORAGE_ENABLED: "false", IRHCF_NATIVE_STORAGE_DIR: "/tmp/storage" }
  }), null);
});

test("enabled native storage requires an absolute data directory and valid encryption key", () => {
  assert.throws(() => createNativeStorageRuntimeFromEnvironment({
    pool: pool(), env: { IRHCF_NATIVE_STORAGE_ENABLED: "true", IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: KEY }
  }), { code: "N_STORAGE_ROOT_REQUIRED" });
  assert.throws(() => createNativeStorageRuntimeFromEnvironment({
    pool: pool(), env: {
      IRHCF_NATIVE_STORAGE_ENABLED: "true",
      IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
      IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: "invalid"
    }
  }), { code: "N_STORAGE_KEY_INVALID" });
});

test("enabled native storage composes an encrypted runtime without enabling paid services", () => {
  const runtime = createNativeStorageRuntimeFromEnvironment({
    pool: pool(),
    env: {
      IRHCF_NATIVE_STORAGE_ENABLED: "true",
      IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
      IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: KEY,
      IRHCF_NATIVE_STORAGE_KEY_ID: "test-v1"
    }
  });
  assert.equal(runtime.getRuntimeState().initialized, false);
  assert.equal(runtime.backup, null);
  assert.equal(typeof runtime.service.put, "function");
  assert.equal(typeof runtime.recoveryWorker.runOnce, "function");
});

test("optional full backup requires a separate absolute backup directory", () => {
  assert.throws(() => createNativeStorageRuntimeFromEnvironment({
    pool: pool(),
    env: {
      IRHCF_NATIVE_STORAGE_ENABLED: "true",
      IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
      IRHCF_NATIVE_STORAGE_BACKUP_DIR: "relative-backup",
      IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: KEY
    }
  }), { code: "N_STORAGE_BACKUP_ROOT_INVALID" });
  const runtime = createNativeStorageRuntimeFromEnvironment({
    pool: pool(),
    env: {
      IRHCF_NATIVE_STORAGE_ENABLED: "true",
      IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
      IRHCF_NATIVE_STORAGE_BACKUP_DIR: "/tmp/irhcf-storage-backups",
      IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: KEY
    }
  });
  assert.equal(typeof runtime.backup.createBackup, "function");
});
