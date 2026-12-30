"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeStorageRuntimeFromEnvironment, createNativeStorageKeyProvider } = require("./native-storage-environment");
const { createNativeStorageEncryption } = require("./native-storage-encryption");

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

test("environment keyring retains old encryption keys while writing with the active key", () => {
  const oldKey = Buffer.alloc(32, 1);
  const newKey = Buffer.alloc(32, 2);
  const provider = createNativeStorageKeyProvider({
    encodedKeyring: JSON.stringify({
      "old-v1": oldKey.toString("base64url"),
      "current-v2": newKey.toString("base64url")
    }),
    keyId: "current-v2"
  });
  const oldAdapter = createNativeStorageEncryption({ keyId: "old-v1", keyProvider: provider });
  const currentAdapter = createNativeStorageEncryption({ keyId: "current-v2", keyProvider: provider });
  const context = { userId: "account-1", objectId: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f" };
  const oldEnvelope = oldAdapter.encrypt(Buffer.from("existing data"), context);
  assert.deepEqual(currentAdapter.decrypt(oldEnvelope, context), Buffer.from("existing data"));
  const newEnvelope = currentAdapter.encrypt(Buffer.from("new data"), context);
  assert.deepEqual(oldAdapter.decrypt(newEnvelope, context), Buffer.from("new data"));
});

test("environment keyring rejects invalid JSON and a missing active key", () => {
  assert.throws(() => createNativeStorageKeyProvider({
    encodedKeyring: "not-json", keyId: "active"
  }), { code: "N_STORAGE_KEYRING_INVALID" });
  assert.throws(() => createNativeStorageKeyProvider({
    encodedKeyring: JSON.stringify({ previous: KEY }), keyId: "active"
  }), { code: "N_STORAGE_KEYRING_ACTIVE_KEY_MISSING" });
  assert.throws(() => createNativeStorageKeyProvider({
    encodedKeyring: JSON.stringify({ active: "weak" }), keyId: "active"
  }), { code: "N_STORAGE_KEY_INVALID" });
});


test("scheduled native storage backups require a separate backup directory", () => {
  assert.throws(() => createNativeStorageRuntimeFromEnvironment({
    pool: pool(),
    env: {
      IRHCF_NATIVE_STORAGE_ENABLED: "true",
      IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
      IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: KEY,
      IRHCF_NATIVE_STORAGE_BACKUP_INTERVAL_MS: "3600000"
    }
  }), { code: "N_STORAGE_BACKUP_ROOT_REQUIRED" });
});

test("scheduled backups are opt-in and expose a supervised worker only with a backup directory", () => {
  const runtime = createNativeStorageRuntimeFromEnvironment({
    pool: pool(),
    env: {
      IRHCF_NATIVE_STORAGE_ENABLED: "true",
      IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
      IRHCF_NATIVE_STORAGE_BACKUP_DIR: "/tmp/irhcf-storage-backups",
      IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: KEY,
      IRHCF_NATIVE_STORAGE_BACKUP_INTERVAL_MS: "3600000",
      IRHCF_NATIVE_STORAGE_BACKUP_KEEP_LAST: "3",
      IRHCF_NATIVE_STORAGE_BACKUP_MAX_BACKUPS: "8"
    }
  });
  assert.equal(runtime.backupWorker.getRuntimeState().enabled, true);
  assert.equal(runtime.backupWorker.getRuntimeState().running, false);
  assert.equal(runtime.backupWorker.getRuntimeState().intervalMs, 3600000);
  assert.equal(runtime.backupWorker.getRuntimeState().keepLast, 3);
  assert.equal(runtime.backupWorker.getRuntimeState().maxBackups, 8);
});

test("invalid scheduled backup intervals are rejected by environment configuration", () => {
  assert.throws(() => createNativeStorageRuntimeFromEnvironment({
    pool: pool(),
    env: {
      IRHCF_NATIVE_STORAGE_ENABLED: "true",
      IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
      IRHCF_NATIVE_STORAGE_BACKUP_DIR: "/tmp/irhcf-storage-backups",
      IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: KEY,
      IRHCF_NATIVE_STORAGE_BACKUP_INTERVAL_MS: "30000"
    }
  }), { code: "N_STORAGE_BACKUP_INTERVAL_INVALID" });
});


test("durable key rotation worker is opt-in and batch size is bounded", () => {
  const runtime = createNativeStorageRuntimeFromEnvironment({
    pool: pool(),
    env: {
      IRHCF_NATIVE_STORAGE_ENABLED: "true",
      IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
      IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: KEY
    }
  });
  assert.equal(runtime.keyRotationWorker.getRuntimeState().enabled, false);
  const scheduled = createNativeStorageRuntimeFromEnvironment({
    pool: pool(),
    env: {
      IRHCF_NATIVE_STORAGE_ENABLED: "true",
      IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
      IRHCF_NATIVE_STORAGE_ENCRYPTION_KEYS: JSON.stringify({
        "old-v1": KEY,
        "new-v2": Buffer.alloc(32, 8).toString("base64url")
      }),
      IRHCF_NATIVE_STORAGE_KEY_ID: "new-v2",
      IRHCF_NATIVE_STORAGE_KEY_ROTATION_INTERVAL_MS: "3600000",
      IRHCF_NATIVE_STORAGE_KEY_ROTATION_BATCH_SIZE: "5"
    }
  });
  assert.equal(scheduled.keyRotationWorker.getRuntimeState().enabled, true);
  assert.equal(scheduled.keyRotationWorker.getRuntimeState().batchSize, 5);
  assert.equal(scheduled.keyRotationWorker.getRuntimeState().running, false);
});

test("invalid key rotation schedules and batch sizes are rejected", () => {
  const base = {
    IRHCF_NATIVE_STORAGE_ENABLED: "true",
    IRHCF_NATIVE_STORAGE_DIR: "/tmp/irhcf-storage",
    IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY: KEY
  };
  assert.throws(() => createNativeStorageRuntimeFromEnvironment({
    pool: pool(), env: { ...base, IRHCF_NATIVE_STORAGE_KEY_ROTATION_INTERVAL_MS: "30000" }
  }), { code: "N_STORAGE_ROTATION_INTERVAL_INVALID" });
  assert.throws(() => createNativeStorageRuntimeFromEnvironment({
    pool: pool(), env: { ...base, IRHCF_NATIVE_STORAGE_KEY_ROTATION_BATCH_SIZE: "26" }
  }), { code: "N_STORAGE_ROTATION_BATCH_INVALID" });
});
