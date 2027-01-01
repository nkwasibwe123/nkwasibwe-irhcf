"use strict";

function createNativeReleaseQueueMonitor({
  store,
  providers,
  enabled = true,
  pollIntervalMs = 30000,
  logger = console
} = {}) {
  if (!store || typeof store.countQueuedReleases !== "function" || !providers || typeof providers.readiness !== "function") {
    throw new TypeError("Native release monitor requires a release store and provider registry.");
  }
  const interval = Number.isFinite(Number(pollIntervalMs)) ? Math.max(5000, Math.min(300000, Number(pollIntervalMs))) : 30000;
  let timer = null;
  let polling = false;
  const state = {
    active: enabled === true,
    pollIntervalMs: interval,
    lastPollAt: null,
    lastError: null,
    lastResult: null
  };

  async function pollOnce() {
    if (!state.active) return { active: false, skipped: true };
    if (polling) return { active: true, skipped: true, reason: "poll-in-progress" };
    polling = true;
    try {
      const [queueCount, readiness] = await Promise.all([
        store.countQueuedReleases(),
        Promise.resolve().then(() => providers.readiness())
      ]);
      state.lastPollAt = new Date().toISOString();
      state.lastError = null;
      state.lastResult = Object.freeze({
        queueCount: Number.isFinite(Number(queueCount)) ? Math.max(0, Number(queueCount)) : 0,
        runtimeProviderReady: readiness?.runtimeReady === true,
        providerSetReady: readiness?.providerSetReady === true,
        providerExecutionGateOpen: readiness?.executionEnabled === true,
        executionEnabled: false,
        releaseExecutionEnabled: false,
        checkedAt: state.lastPollAt
      });
      return { active: true, ...state.lastResult };
    } catch (error) {
      state.lastError = String(error?.message || error).slice(0, 500);
      logger.warn?.("[N_RENDERING_POWER] Release queue monitor failed:", state.lastError);
      return { active: true, error: state.lastError };
    } finally {
      polling = false;
    }
  }

  function start() {
    if (!state.active || timer) return getRuntimeState();
    void pollOnce();
    timer = setInterval(() => { void pollOnce(); }, interval);
    timer.unref?.();
    return getRuntimeState();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    return getRuntimeState();
  }

  function getRuntimeState() {
    return { ...state, running: Boolean(timer), polling, timerActive: Boolean(timer) };
  }

  return { pollOnce, start, stop, getRuntimeState };
}

module.exports = { createNativeReleaseQueueMonitor };
