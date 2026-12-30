"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeStorageBackupWorker } = require("./native-storage-backup-worker");

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setIntervalFn(fn, ms) {
      const timer = { fn, ms, unrefCalled: false, unref() { this.unrefCalled = true; } };
      timers.push(timer);
      return timer;
    },
    clearIntervalFn(timer) { timer.cleared = true; }
  };
}

test("automatic backup worker is disabled by default and does not schedule timers", async () => {
  const timers = fakeTimers();
  const worker = createNativeStorageBackupWorker({
    backup: { createBackup: async () => ({}), pruneBackups: async () => ({}) },
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn
  });
  assert.equal(worker.getRuntimeState().enabled, false);
  await worker.start();
  assert.equal(worker.getRuntimeState().running, false);
  assert.equal(timers.timers.length, 0);
  await assert.rejects(worker.runOnce(), { code: "N_STORAGE_BACKUP_WORKER_DISABLED" });
});

test("scheduled backup runs backup and bounded retention without overlapping runs", async () => {
  const timers = fakeTimers();
  let release;
  let creates = 0;
  let prunes = 0;
  const worker = createNativeStorageBackupWorker({
    backup: {
      createBackup: async () => {
        creates += 1;
        await new Promise(resolve => { release = resolve; });
        return { backupId: "backup-1" };
      },
      pruneBackups: async options => {
        prunes += 1;
        assert.equal(options.keepLast, 2);
        assert.equal(options.maxBackups, 4);
        return { retainedBackups: 2 };
      }
    },
    intervalMs: 60000,
    keepLast: 2,
    maxBackups: 4,
    maxAgeMs: 100000,
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
    now: () => 1700000000000
  });
  await worker.start();
  assert.equal(worker.getRuntimeState().running, true);
  assert.equal(timers.timers.length, 1);
  assert.equal(timers.timers[0].ms, 60000);
  assert.equal(timers.timers[0].unrefCalled, true);
  const first = worker.runOnce();
  const second = worker.runOnce();
  assert.equal(creates, 1);
  release();
  const [result, duplicateResult] = await Promise.all([first, second]);
  assert.deepEqual(duplicateResult, result);
  assert.equal(result.backupId, "backup-1");
  assert.equal(prunes, 1);
  assert.equal(worker.getRuntimeState().lastBackupId, "backup-1");
  assert.equal(worker.getRuntimeState().lastError, null);
  await worker.stop();
  assert.equal(timers.timers[0].cleared, true);
  assert.equal(worker.getRuntimeState().running, false);
});

test("backup worker validates interval and retention policy before scheduling", () => {
  const backup = { createBackup: async () => ({}), pruneBackups: async () => ({}) };
  assert.throws(() => createNativeStorageBackupWorker({ backup, intervalMs: 1000 }), {
    code: "N_STORAGE_BACKUP_INTERVAL_INVALID"
  });
  assert.throws(() => createNativeStorageBackupWorker({
    backup, intervalMs: 60000, keepLast: 0
  }), { code: "N_STORAGE_BACKUP_RETENTION_INVALID" });
  assert.throws(() => createNativeStorageBackupWorker({
    backup, intervalMs: 60000, keepLast: 5, maxBackups: 4
  }), { code: "N_STORAGE_BACKUP_RETENTION_INVALID" });
});
