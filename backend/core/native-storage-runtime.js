"use strict";

const { createNativeFileStorage } = require("./native-file-storage");
const { createNativeStorageEncryption } = require("./native-storage-encryption");
const { createEncryptedNativeFileStorage } = require("./native-encrypted-file-storage");
const {
  ensureNativeStorageMetadataSchema,
  createNativeStorageMetadataRepository
} = require("./native-storage-metadata");
const {
  ensureNativeStorageOperationsSchema,
  createNativeStorageOperationsRepository,
  createNativeStorageRecoveryWorker
} = require("./native-storage-operations");
const { createNativeStorageService } = require("./native-storage-service");
const { createNativeStorageSnapshotLock } = require("./native-storage-snapshot-lock");
const { createNativeStorageBackup } = require("./native-storage-backup");
const { createNativeStorageDatabaseBackup } = require("./native-storage-database-backup");
const { createNativeStorageFullBackup } = require("./native-storage-full-backup");
const { createNativeStorageBackupWorker } = require("./native-storage-backup-worker");
const {
  ensureNativeStorageKeyRotationSchema,
  createNativeStorageKeyRotationRepository,
  createNativeStorageKeyRotationWorker
} = require("./native-storage-key-rotation");

function createNativeStorageRuntime({
  pool,
  rootDir,
  backupRoot = null,
  maxBackupBytes,
  keyProvider,
  keyId = "local-v1",
  recoveryWorkerId = "n-storage-recovery",
  recoveryBatchSize = 25,
  recoveryIntervalMs = 15000,
  backupIntervalMs = 0,
  backupKeepLast = 3,
  backupMaxBackups = 10,
  backupMaxAgeMs = 30 * 24 * 60 * 60 * 1000,
  keyRotationIntervalMs = 0,
  keyRotationBatchSize = 10,
  logger = console,
  metadataOptions
} = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new Error("Native storage runtime requires a PostgreSQL pool.");
  }
  if (!rootDir) throw new Error("Native storage runtime requires an explicit storage root.");
  if (typeof keyProvider !== "function") {
    const error = new Error("Native storage runtime requires an injected encryption key provider.");
    error.code = "N_STORAGE_KEY_PROVIDER_REQUIRED";
    throw error;
  }

  const disk = createNativeFileStorage({ rootDir });
  const encryption = createNativeStorageEncryption({ keyProvider, keyId });
  const encryptedStorage = createEncryptedNativeFileStorage({ storage: disk, encryption });
  const metadata = createNativeStorageMetadataRepository(pool, metadataOptions);
  const operations = createNativeStorageOperationsRepository(pool);
  const keyRotationJobs = createNativeStorageKeyRotationRepository(pool);
  const snapshotLock = createNativeStorageSnapshotLock({ pool });
  const service = createNativeStorageService({ encryptedStorage, metadata, operations, snapshotLock });
  const backup = backupRoot ? createNativeStorageFullBackup({
    fileBackup: createNativeStorageBackup({ storageRoot: rootDir, backupRoot, encryption, maxBackupBytes }),
    databaseBackup: createNativeStorageDatabaseBackup({ pool }),
    encryption,
    backupRoot,
    storageRoot: rootDir,
    snapshotLock
  }) : null;
  const keyRotationWorker = createNativeStorageKeyRotationWorker({
    jobs: keyRotationJobs,
    service,
    intervalMs: keyRotationIntervalMs,
    batchSize: keyRotationBatchSize,
    logger
  });
  const backupWorker = backup ? createNativeStorageBackupWorker({
    backup,
    intervalMs: backupIntervalMs,
    keepLast: backupKeepLast,
    maxBackups: backupMaxBackups,
    maxAgeMs: backupMaxAgeMs,
    logger
  }) : null;
  const recovery = createNativeStorageRecoveryWorker({
    operations,
    handlers: service.createRecoveryHandlers(),
    workerId: recoveryWorkerId,
    batchSize: recoveryBatchSize
  });

  let initialized = false;
  let initializing = null;
  let timer = null;
  let running = false;
  let lastRunAt = null;
  let lastResult = null;
  let lastError = null;
  let inFlight = null;
  const interval = Math.max(1000, Math.min(300000, Number(recoveryIntervalMs) || 15000));

  async function runOnce() {
    if (!initialized) throw new Error("Native storage runtime must be initialized before recovery starts.");
    if (inFlight) return inFlight;
    inFlight = recovery.runOnce()
      .then(result => {
        lastRunAt = new Date().toISOString();
        lastResult = result;
        lastError = null;
        return result;
      })
      .catch(error => {
        lastRunAt = new Date().toISOString();
        lastError = String(error?.message || error).slice(0, 300);
        throw error;
      })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  const recoveryWorker = Object.freeze({
    async start() {
      if (running) return;
      if (!initialized) throw new Error("Initialize native storage before starting recovery.");
      running = true;
      void runOnce().catch(error => logger.error?.("[N_STORAGE_RECOVERY] Initial run failed:", error));
      timer = setInterval(() => {
        void runOnce().catch(error => logger.error?.("[N_STORAGE_RECOVERY] Run failed:", error));
      }, interval);
      if (typeof timer?.unref === "function") timer.unref();
    },
    async stop() {
      running = false;
      if (timer) clearInterval(timer);
      timer = null;
      if (inFlight) await inFlight.catch(() => {});
    },
    runOnce,
    getRuntimeState() {
      return { running, intervalMs: interval, lastRunAt, lastResult, lastError, inFlight: Boolean(inFlight) };
    }
  });

  async function startKeyRotation({ userId, sourceKeyId, targetKeyId = keyId } = {}) {
    if (!initialized) throw new Error("Initialize native storage before scheduling key rotation.");
    return keyRotationJobs.enqueue({ userId, sourceKeyId, targetKeyId });
  }

  async function getKeyRotationJob(jobId) {
    if (!initialized) throw new Error("Initialize native storage before reading key rotation jobs.");
    return keyRotationJobs.get(jobId);
  }

  async function listKeyRotationJobs(userId, options) {
    if (!initialized) throw new Error("Initialize native storage before reading key rotation jobs.");
    return keyRotationJobs.list(userId, options);
  }

  async function getEncryptionKeyUsage(userId) {
    if (!initialized) throw new Error("Initialize native storage before reading encryption key usage.");
    return metadata.keyUsage(userId);
  }

  async function initialize() {
    if (initialized) return { initialized: true, alreadyInitialized: true };
    if (initializing) {
      await initializing;
      return { initialized: true, alreadyInitialized: true };
    }
    initializing = (async () => {
      await ensureNativeStorageMetadataSchema(pool);
      await ensureNativeStorageOperationsSchema(pool);
      await ensureNativeStorageKeyRotationSchema(pool);
      initialized = true;
      return { initialized: true, alreadyInitialized: false };
    })();
    try {
      return await initializing;
    } finally {
      initializing = null;
    }
  }

  return Object.freeze({
    initialize,
    service,
    backup,
    snapshotLock,
    recoveryWorker,
    backupWorker,
    keyRotationJobs,
    keyRotationWorker,
    startKeyRotation,
    getKeyRotationJob,
    listKeyRotationJobs,
    getEncryptionKeyUsage,
    getRuntimeState() {
      return { initialized, encrypted: true, recovery: recoveryWorker.getRuntimeState(), backup: backupWorker?.getRuntimeState() || { enabled: false, reason: backup ? "schedule_disabled" : "backup_root_not_configured" }, keyRotation: keyRotationWorker.getRuntimeState() };
    }
  });
}

module.exports = { createNativeStorageRuntime };
