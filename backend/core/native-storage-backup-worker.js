"use strict";

function createNativeStorageBackupWorker({
  backup,
  intervalMs = 0,
  keepLast = 3,
  maxBackups = 10,
  maxAgeMs = 30 * 24 * 60 * 60 * 1000,
  logger = console,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  now = () => Date.now()
} = {}) {
  if (!backup || typeof backup.createBackup !== "function" || typeof backup.pruneBackups !== "function") {
    throw new Error("Native storage backup worker requires a full backup adapter with retention.");
  }
  const interval = Number(intervalMs);
  if (!Number.isSafeInteger(interval) || interval < 0 || (interval > 0 && interval < 60000)) {
    const error = new Error("Native storage backup interval must be zero (disabled) or at least 60 seconds.");
    error.code = "N_STORAGE_BACKUP_INTERVAL_INVALID";
    throw error;
  }
  const keep = Number(keepLast);
  const maximum = Number(maxBackups);
  const ageLimit = Number(maxAgeMs);
  if (!Number.isSafeInteger(keep) || keep < 1 || !Number.isSafeInteger(maximum) ||
      maximum < keep || maximum > 1000 || !Number.isSafeInteger(ageLimit) || ageLimit < 0) {
    const error = new Error("Native storage backup retention policy is invalid.");
    error.code = "N_STORAGE_BACKUP_RETENTION_INVALID";
    throw error;
  }
  let running = false;
  let timer = null;
  let inFlight = null;
  let lastRunAt = null;
  let lastBackupId = null;
  let lastRetention = null;
  let lastError = null;

  async function runOnce() {
    if (interval === 0) {
      const error = new Error("Automatic native storage backups are disabled.");
      error.code = "N_STORAGE_BACKUP_WORKER_DISABLED";
      throw error;
    }
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const created = await backup.createBackup();
      const retention = await backup.pruneBackups({ keepLast, maxBackups, maxAgeMs, now: now() });
      lastRunAt = new Date(now()).toISOString();
      lastBackupId = created.backupId;
      lastRetention = retention;
      lastError = null;
      return { backupId: created.backupId, retention };
    })().catch(error => {
      lastRunAt = new Date(now()).toISOString();
      lastError = String(error?.message || error).slice(0, 300);
      throw error;
    }).finally(() => { inFlight = null; });
    return inFlight;
  }

  return Object.freeze({
    async start() {
      if (interval === 0) return;
      if (running) return;
      running = true;
      timer = setIntervalFn(() => {
        void runOnce().catch(error => logger.error?.("[N_STORAGE_BACKUP] Scheduled backup failed:", error));
      }, interval);
      if (typeof timer?.unref === "function") timer.unref();
    },
    async stop() {
      running = false;
      if (timer) clearIntervalFn(timer);
      timer = null;
      if (inFlight) await inFlight.catch(() => {});
    },
    runOnce,
    getRuntimeState() {
      return {
        enabled: interval > 0,
        running,
        intervalMs: interval,
        keepLast,
        maxBackups,
        maxAgeMs,
        lastRunAt,
        lastBackupId,
        lastRetention,
        lastError,
        inFlight: Boolean(inFlight)
      };
    }
  });
}

module.exports = { createNativeStorageBackupWorker };
