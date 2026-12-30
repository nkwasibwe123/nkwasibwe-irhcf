"use strict";

const DEFAULT_INTERVAL_MS = 30_000;
const MIN_INTERVAL_MS = 10_000;
const MAX_INTERVAL_MS = 5 * 60_000;
const NODE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NODE_TOKEN = /^[A-Za-z0-9_-]{40,60}$/;

function readAgentConfig(env = process.env) {
  const baseUrl = String(env.N_INTERNET_CONTROL_URL || "").trim().replace(/\\/+$/, "");
  const nodeId = String(env.N_INTERNET_NODE_ID || "").trim();
  const token = String(env.N_INTERNET_NODE_TOKEN || "").trim();
  const rawInterval = env.N_INTERNET_HEARTBEAT_INTERVAL_MS;
  const intervalMs = rawInterval === undefined ? DEFAULT_INTERVAL_MS : Number(rawInterval);
  let parsed;
  try { parsed = new URL(baseUrl); } catch { parsed = null; }
  if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/api/n-internet") {
    throw new Error("N_INTERNET_CONTROL_URL must be the HTTPS /api/n-internet base URL.");
  }
  if (!NODE_ID.test(nodeId)) throw new Error("N_INTERNET_NODE_ID must be a valid UUID.");
  if (!NODE_TOKEN.test(token)) throw new Error("N_INTERNET_NODE_TOKEN is missing or invalid.");
  if (!Number.isSafeInteger(intervalMs) || intervalMs < MIN_INTERVAL_MS || intervalMs > MAX_INTERVAL_MS) {
    throw new RangeError("Heartbeat interval must be between 10000 and 300000 milliseconds.");
  }
  return Object.freeze({ baseUrl, nodeId, token, intervalMs });
}

function createNInternetNodeAgent({
  config,
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
  timeoutMs = 8000,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout
} = {}) {
  if (!config || typeof config !== "object") throw new TypeError("Validated node-agent config is required.");
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30_000) throw new RangeError("timeoutMs must be between 1000 and 30000.");
  if (typeof setTimeoutImpl !== "function" || typeof clearTimeoutImpl !== "function") throw new TypeError("Timer implementations are required.");
  let stopped = false;
  let inFlight = false;
  let controllerInFlight = null;
  let scheduleTimer = null;
  let running = false;
  let lastResult = Object.freeze({ state: "not_started", checkedAt: null, failures: 0 });

  async function heartbeat() {
    if (stopped || inFlight) return lastResult;
    inFlight = true;
    const controller = new AbortController();
    controllerInFlight = controller;
    const timer = setTimeoutImpl(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(config.baseUrl + "/nodes/" + encodeURIComponent(config.nodeId) + "/heartbeat", {
        method: "POST",
        headers: { Authorization: "Bearer " + config.token, Accept: "application/json" },
        signal: controller.signal
      });
      if (response.status === 401 || response.status === 403) {
        stopped = true;
        running = false;
        if (scheduleTimer !== null) {
          clearTimeoutImpl(scheduleTimer);
          scheduleTimer = null;
        }
        lastResult = Object.freeze({ state: "revoked_or_unauthorized", checkedAt: now().toISOString(), failures: lastResult.failures + 1 });
        return lastResult;
      }
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.success !== true || body.nodeId !== config.nodeId || body.networkForwardingActive !== false) {
        throw new Error("Control plane rejected or could not verify the node heartbeat.");
      }
      if (!stopped) lastResult = Object.freeze({ state: "online", checkedAt: now().toISOString(), failures: 0, nodeState: String(body.state || "unknown") });
    } catch {
      if (!stopped) lastResult = Object.freeze({ state: "offline_or_unverified", checkedAt: now().toISOString(), failures: lastResult.failures + 1 });
    } finally {
      clearTimeoutImpl(timer);
      if (controllerInFlight === controller) controllerInFlight = null;
      inFlight = false;
    }
    return lastResult;
  }

  function scheduleNext() {
    if (!running || stopped) return;
    scheduleTimer = setTimeoutImpl(async () => {
      scheduleTimer = null;
      await heartbeat();
      scheduleNext();
    }, config.intervalMs);
  }

  async function start() {
    if (stopped) throw new Error("A stopped node agent cannot be restarted; create a new agent instance.");
    if (running) return lastResult;
    running = true;
    await heartbeat();
    scheduleNext();
    return lastResult;
  }

  function stop() {
    stopped = true;
    running = false;
    if (scheduleTimer !== null) {
      clearTimeoutImpl(scheduleTimer);
      scheduleTimer = null;
    }
    if (controllerInFlight) controllerInFlight.abort();
  }

  function status() {
    return Object.freeze({ ...lastResult, running, stopped });
  }

  return Object.freeze({ heartbeat, start, stop, status });
}

module.exports = { createNInternetNodeAgent, readAgentConfig, DEFAULT_INTERVAL_MS, MIN_INTERVAL_MS, MAX_INTERVAL_MS };
