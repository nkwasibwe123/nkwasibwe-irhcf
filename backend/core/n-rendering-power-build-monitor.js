"use strict";

function createNativeBuildQueueMonitor({
  store,
  providers,
  enabled = true,
  pollIntervalMs = 30000,
  logger = console,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
} = {}) {
  if (!store || typeof store.listQueuedBuilds !== "function") {
    throw new TypeError("Native build queue monitor requires a durable build queue store.");
  }
  if (!providers || typeof providers.readiness !== "function") {
    throw new TypeError("Native build queue monitor requires a native provider registry.");
  }
  const active = enabled !== false;
  const interval = Math.max(5000, Math.min(300000, Number(pollIntervalMs) || 30000));
  let running = false;
  let timer = null;
  let inFlight = null;
  let lastPollAt = null;
  let lastResult = null;
  let lastError = null;

  async function pollOnce() {
    if (!active) return { active: false, observed: false, executionEnabled: false, reason: "N_RP_BUILD_MONITOR_DISABLED" };
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const [builds, exactQueueCount, readiness] = await Promise.all([
          store.listQueuedBuilds(50),
          typeof store.countQueuedBuilds === "function" ? store.countQueuedBuilds() : Promise.resolve(null),
          Promise.resolve(providers.readiness())
        ]);
        const queueSampleCount = Array.isArray(builds) ? builds.length : 0;
        const queueCount = Number.isInteger(exactQueueCount) ? exactQueueCount : null;
        lastPollAt = new Date().toISOString();
        lastError = null;
        lastResult = Object.freeze({
          active: true,
          observed: true,
          queueCount,
          queueSampleCount,
          executionEnabled: false,
          buildProviderReady: readiness.buildReady === true,
          blockedReason: "N_RP_BUILD_EXECUTION_DISABLED",
          checkedAt: lastPollAt
        });
        logger.info?.("[N_RENDERING_POWER] Build queue monitor:", JSON.stringify({
          active: true, queueCount, queueSampleCount, executionEnabled: false,
          buildProviderReady: readiness.buildReady === true
        }));
        return lastResult;
      } catch (error) {
        lastPollAt = new Date().toISOString();
        lastError = String(error?.code || "N_RP_BUILD_MONITOR_POLL_FAILED").slice(0, 120);
        lastResult = Object.freeze({
          active: true, observed: false, queueCount: null, queueSampleCount: null, executionEnabled: false,
          blockedReason: "N_RP_BUILD_MONITOR_POLL_FAILED", checkedAt: lastPollAt
        });
        logger.warn?.("[N_RENDERING_POWER] Build queue monitor poll failed:", lastError);
        return lastResult;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function start() {
    if (!active || running) return;
    running = true;
    pollOnce().catch(() => {});
    timer = setIntervalFn(() => { pollOnce().catch(() => {}); }, interval);
    if (typeof timer?.unref === "function") timer.unref();
  }

  function stop() {
    running = false;
    if (timer) clearIntervalFn(timer);
    timer = null;
  }

  function getRuntimeState() {
    return {
      running,
      active,
      mode: "monitor-only",
      pollIntervalMs: interval,
      lastPollAt,
      lastError,
      lastResult,
      executionEnabled: false
    };
  }

  return Object.freeze({ start, stop, pollOnce, getRuntimeState });
}

module.exports = { createNativeBuildQueueMonitor };
