"use strict";

function isReadinessRecord(value) {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    if (Object.getOwnPropertySymbols(value).length) return false;
    const allowed = new Set(["runtimeReady", "providerSetReady", "executionEnabled"]);
    const keys = Object.getOwnPropertyNames(value);
    if (keys.some(key => !allowed.has(key))) return false;
    return keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && Object.prototype.hasOwnProperty.call(descriptor, "value") &&
        typeof descriptor.value === "boolean";
    });
  } catch {
    return false;
  }
}

function createNativeReleaseQueueMonitor({
  store,
  providers,
  enabled = true,
  pollIntervalMs = 30000,
  logger = console,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
} = {}) {
  if (!store || typeof store.countQueuedReleases !== "function" ||
      !providers || typeof providers.readiness !== "function") {
    throw new TypeError("Native release monitor requires a release store and provider registry.");
  }
  const intervalValue = Number(pollIntervalMs);
  const interval = Number.isFinite(intervalValue)
    ? Math.max(5000, Math.min(300000, intervalValue))
    : 30000;
  const active = enabled !== false;
  let timer = null;
  let inFlight = null;
  let lastPollAt = null;
  let lastError = null;
  let lastResult = null;

  async function pollOnce() {
    if (!active) return { active: false, observed: false, executionEnabled: false, reason: "N_RP_RELEASE_MONITOR_DISABLED" };
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const [queueCount, readiness] = await Promise.all([
          store.countQueuedReleases(),
          Promise.resolve().then(() => providers.readiness())
        ]);
        if (!Number.isSafeInteger(queueCount) || queueCount < 0) {
          throw Object.assign(new Error("Release queue count is invalid."), { code: "N_RP_RELEASE_QUEUE_COUNT_INVALID" });
        }
        if (!isReadinessRecord(readiness)) {
          throw Object.assign(new Error("Release provider readiness record is invalid."), { code: "N_RP_RELEASE_READINESS_INVALID" });
        }
        lastPollAt = new Date().toISOString();
        lastError = null;
        lastResult = Object.freeze({
          active: true,
          observed: true,
          queueCount,
          runtimeProviderReady: readiness.runtimeReady === true,
          providerSetReady: readiness.providerSetReady === true,
          providerExecutionGateOpen: readiness.executionEnabled === true,
          executionEnabled: false,
          releaseExecutionEnabled: false,
          blockedReason: "N_RP_RELEASE_EXECUTION_DISABLED",
          checkedAt: lastPollAt
        });
        logger.info?.("[N_RENDERING_POWER] Release queue monitor:", JSON.stringify({
          active: true,
          queueCount,
          runtimeProviderReady: lastResult.runtimeProviderReady,
          providerSetReady: lastResult.providerSetReady,
          executionEnabled: false
        }));
        return lastResult;
      } catch (error) {
        lastPollAt = new Date().toISOString();
        lastError = String(error?.code || "N_RP_RELEASE_MONITOR_POLL_FAILED").slice(0, 120);
        lastResult = Object.freeze({
          active: true,
          observed: false,
          queueCount: null,
          runtimeProviderReady: false,
          providerSetReady: false,
          providerExecutionGateOpen: false,
          executionEnabled: false,
          releaseExecutionEnabled: false,
          blockedReason: "N_RP_RELEASE_MONITOR_POLL_FAILED",
          checkedAt: lastPollAt
        });
        logger.warn?.("[N_RENDERING_POWER] Release queue monitor poll failed:", lastError);
        return lastResult;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function start() {
    if (!active || timer) return getRuntimeState();
    void pollOnce().catch(() => {});
    timer = setIntervalFn(() => { void pollOnce().catch(() => {}); }, interval);
    timer?.unref?.();
    return getRuntimeState();
  }

  function stop() {
    if (timer) clearIntervalFn(timer);
    timer = null;
    return getRuntimeState();
  }

  function getRuntimeState() {
    return {
      running: Boolean(timer),
      active,
      mode: "monitor-only",
      pollIntervalMs: interval,
      lastPollAt,
      lastError,
      lastResult,
      polling: Boolean(inFlight),
      executionEnabled: false,
      releaseExecutionEnabled: false
    };
  }

  return Object.freeze({ pollOnce, start, stop, getRuntimeState });
}

module.exports = { createNativeReleaseQueueMonitor };
