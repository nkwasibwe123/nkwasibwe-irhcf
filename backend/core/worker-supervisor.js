"use strict";

/**
 * In-process supervision for recoverable background workers.
 *
 * This improves process-level resilience only. It cannot keep a service alive
 * when the host, network, database, disk, or entire region is unavailable.
 * Production deployments still need an external health checker and a second
 * failure domain. Workers must be idempotent because a restart can replay work.
 */
class WorkerSupervisor {
  constructor({
    workers = [],
    pollIntervalMs = 15000,
    restartBaseDelayMs = 5000,
    restartMaxDelayMs = 300000,
    logger = console,
    now = () => Date.now(),
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval
  } = {}) {
    this.pollIntervalMs = Math.max(1000, Number(pollIntervalMs) || 15000);
    this.restartBaseDelayMs = Math.max(250, Number(restartBaseDelayMs) || 5000);
    this.restartMaxDelayMs = Math.max(this.restartBaseDelayMs, Number(restartMaxDelayMs) || 300000);
    this.logger = logger;
    this.now = now;
    this.setIntervalFn = setIntervalFn;
    this.clearIntervalFn = clearIntervalFn;
    this.entries = new Map();
    this.timer = null;
    this.running = false;
    this.lastCheckAt = null;
    for (const worker of workers) this.register(worker.name, worker.instance);
  }

  register(name, instance) {
    const key = String(name || "").trim();
    if (!key || !instance || typeof instance.start !== "function") {
      throw new Error("A worker name and start-capable instance are required.");
    }
    if (this.entries.has(key)) throw new Error("Worker is already registered: " + key);
    this.entries.set(key, {
      name: key, instance, failures: 0, nextAttemptAt: 0,
      lastStartedAt: null, lastError: null, restarts: 0, starting: false, stopWhenStarted: false,
      startPromise: null
    });
    return this;
  }

  startWorker(entry) {
    if (entry.startPromise) return entry.startPromise;
    const pending = this.performStartWorker(entry);
    entry.startPromise = pending.finally(() => { entry.startPromise = null; });
    return entry.startPromise;
  }

  async performStartWorker(entry) {
    try {
      const state = typeof entry.instance.getRuntimeState === "function"
        ? entry.instance.getRuntimeState() : null;
      if (state?.running) return { started: false, reason: "already_running" };
      if (entry.starting) return { started: false, reason: "starting" };
      entry.starting = true;
      await entry.instance.start();
      if (entry.stopWhenStarted) {
        entry.stopWhenStarted = false;
        try { await entry.instance.stop?.(); }
        catch (error) { this.logger.error?.("[WORKER_SUPERVISOR] Deferred stop failed:", entry.name, error); }
        return { started: false, reason: "stopped_during_start" };
      }
      entry.failures = 0;
      entry.nextAttemptAt = 0;
      entry.lastStartedAt = new Date(this.now()).toISOString();
      entry.lastError = null;
      return { started: true };
    } catch (error) {
      this.recordFailure(entry, error);
      return { started: false, reason: entry.lastError };
    } finally {
      entry.starting = false;
    }
  }

  recordFailure(entry, error) {
    entry.failures += 1;
    entry.lastError = String(error?.message || error).slice(0, 500);
    const exponent = Math.min(16, entry.failures - 1);
    const delay = Math.min(this.restartMaxDelayMs, this.restartBaseDelayMs * (2 ** exponent));
    entry.nextAttemptAt = this.now() + delay;
    this.logger.error?.("[WORKER_SUPERVISOR] Worker start failed:", entry.name, entry.lastError);
  }

  async tick() {
    const outcomes = [];
    for (const entry of this.entries.values()) {
      let state = null;
      try {
        state = typeof entry.instance.getRuntimeState === "function"
          ? entry.instance.getRuntimeState() : null;
      } catch (error) {
        this.recordFailure(entry, error);
        outcomes.push({ name: entry.name, action: "state_error", error: entry.lastError });
        continue;
      }
      if (entry.starting) {
        outcomes.push({ name: entry.name, action: "starting" });
        continue;
      }
      if (state?.running) {
        entry.failures = 0;
        entry.nextAttemptAt = 0;
        outcomes.push({ name: entry.name, action: "healthy" });
        continue;
      }
      if (this.now() < entry.nextAttemptAt) {
        outcomes.push({ name: entry.name, action: "backoff", retryAt: entry.nextAttemptAt });
        continue;
      }
      const restarted = await this.startWorker(entry);
      if (restarted.started) {
        entry.restarts += 1;
        outcomes.push({ name: entry.name, action: "restarted" });
      } else {
        outcomes.push({ name: entry.name, action: "restart_failed", error: restarted.reason || entry.lastError });
      }
    }
    this.lastCheckAt = new Date(this.now()).toISOString();
    return outcomes;
  }

  start({ startImmediately = true } = {}) {
    if (this.running) return this;
    this.running = true;
    for (const entry of this.entries.values()) {
      this.startWorker(entry).catch(error => {
        this.logger.error?.("[WORKER_SUPERVISOR] Worker startup failed:", entry.name, error);
      });
    }
    this.timer = this.setIntervalFn(() => {
      this.tick().catch(error => this.logger.error?.("[WORKER_SUPERVISOR] Tick failed:", error));
    }, this.pollIntervalMs);
    if (typeof this.timer?.unref === "function") this.timer.unref();
    if (startImmediately) this.tick().catch(error => this.logger.error?.("[WORKER_SUPERVISOR] Initial check failed:", error));
    return this;
  }

  async stop({ stopWorkers = false } = {}) {
    this.running = false;
    if (this.timer) this.clearIntervalFn(this.timer);
    this.timer = null;
    if (!stopWorkers) return [];

    const stopping = [];
    const starting = [];
    for (const entry of this.entries.values()) {
      // Stop immediately for running workers. If startup is still in flight,
      // request a second stop after it settles and await that deferred stop too.
      if (entry.starting) entry.stopWhenStarted = true;
      if (entry.startPromise) starting.push(entry.startPromise);
      try {
        const result = entry.instance.stop?.();
        if (result && typeof result.then === "function") {
          stopping.push(result.catch(error => {
            this.logger.error?.("[WORKER_SUPERVISOR] Stop failed:", entry.name, error);
            throw error;
          }));
        }
      } catch (error) {
        this.logger.error?.("[WORKER_SUPERVISOR] Stop failed:", entry.name, error);
        stopping.push(Promise.reject(error));
      }
    }
    const results = await Promise.allSettled([...stopping, ...starting]);
    return results;
  }

  getRuntimeState() {
    return {
      running: this.running,
      pollIntervalMs: this.pollIntervalMs,
      lastCheckAt: this.lastCheckAt,
      workers: [...this.entries.values()].map(entry => ({
        name: entry.name, failures: entry.failures, restarts: entry.restarts,
        nextAttemptAt: entry.nextAttemptAt || null,
        lastStartedAt: entry.lastStartedAt, lastError: entry.lastError,
        workerState: typeof entry.instance.getRuntimeState === "function"
          ? entry.instance.getRuntimeState() : null
      }))
    };
  }
}

module.exports = { WorkerSupervisor };
