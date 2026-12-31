"use strict";

const { cleanupExpiredNccDeviceNonces, cleanupExpiredNccDeviceChallenges } = require("./ncc-device-proof");

class NccDeviceNonceCleanupWorker {
  constructor({
    pool,
    intervalMs = 60 * 60 * 1000,
    batchSize = 500,
    maxBatchesPerTick = 5,
    logger = console,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval
  } = {}) {
    if (!pool || typeof pool.query !== "function") throw new TypeError("NCC nonce cleanup requires PostgreSQL.");
    this.pool = pool;
    this.intervalMs = Math.max(60_000, Number(intervalMs) || 60 * 60 * 1000);
    this.batchSize = Math.max(1, Math.min(5000, Math.trunc(Number(batchSize) || 500)));
    this.maxBatchesPerTick = Math.max(1, Math.min(20, Math.trunc(Number(maxBatchesPerTick) || 5)));
    this.logger = logger;
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.timer = null;
    this.running = false;
    this.inFlight = false;
    this.lastRunAt = null;
    this.lastDeleted = 0;
    this.lastDeletedNonces = 0;
    this.lastDeletedChallenges = 0;
    this.lastError = null;
  }

  start() {
    if (this.running) return this;
    this.running = true;
    this.tick().catch(error => this.recordError(error));
    this.timer = this.setIntervalFn(() => {
      this.tick().catch(error => this.recordError(error));
    }, this.intervalMs);
    if (typeof this.timer?.unref === "function") this.timer.unref();
    return this;
  }

  async tick() {
    if (!this.running || this.inFlight) return { skipped: true, deleted: 0 };
    this.inFlight = true;
    let deletedNonces = 0;
    let deletedChallenges = 0;
    try {
      for (let batch = 0; batch < this.maxBatchesPerTick; batch += 1) {
        const count = await cleanupExpiredNccDeviceNonces(this.pool, { limit: this.batchSize });
        deletedNonces += count;
        if (count < this.batchSize) break;
      }
      for (let batch = 0; batch < this.maxBatchesPerTick; batch += 1) {
        const count = await cleanupExpiredNccDeviceChallenges(this.pool, { limit: this.batchSize });
        deletedChallenges += count;
        if (count < this.batchSize) break;
      }
      const deleted = deletedNonces + deletedChallenges;
      this.lastRunAt = new Date().toISOString();
      this.lastDeleted = deleted;
      this.lastDeletedNonces = deletedNonces;
      this.lastDeletedChallenges = deletedChallenges;
      this.lastError = null;
      return { skipped: false, deleted, deletedNonces, deletedChallenges };
    } catch (error) {
      this.recordError(error);
      throw error;
    } finally {
      this.inFlight = false;
    }
  }

  recordError(error) {
    this.lastError = String(error?.message || error).slice(0, 300);
    this.logger.error?.("[NCC_NONCE_CLEANUP] Cleanup failed:", this.lastError);
  }

  stop() {
    this.running = false;
    if (this.timer) this.clearIntervalFn(this.timer);
    this.timer = null;
  }

  getRuntimeState() {
    return {
      running: this.running,
      intervalMs: this.intervalMs,
      inFlight: this.inFlight,
      lastRunAt: this.lastRunAt,
      lastDeleted: this.lastDeleted,
      lastDeletedNonces: this.lastDeletedNonces,
      lastDeletedChallenges: this.lastDeletedChallenges,
      lastError: this.lastError
    };
  }
}

module.exports = { NccDeviceNonceCleanupWorker };
