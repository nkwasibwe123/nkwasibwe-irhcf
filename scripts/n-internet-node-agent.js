"use strict";

const NODE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NODE_TOKEN = /^[A-Za-z0-9_-]{40,60}$/;
const DEFAULT_API_BASE = "https://nkwasibwe-irhcf.onrender.com";

function positiveInteger(value, fallback, min, max, label) {
  const number = value === undefined || value === "" ? fallback : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new RangeError(label + " must be between " + min + " and " + max);
  }
  return number;
}

function normalizeConfig(env = process.env, options = {}) {
  const nodeId = String(env.N_INTERNET_NODE_ID || "").trim();
  const token = String(env.N_INTERNET_NODE_TOKEN || "").trim();
  if (!NODE_ID.test(nodeId)) throw new TypeError("N_INTERNET_NODE_ID must be a valid UUID");
  if (!NODE_TOKEN.test(token)) throw new TypeError("N_INTERNET_NODE_TOKEN must be a valid node heartbeat credential");
  const apiBase = String(env.N_INTERNET_API_BASE || DEFAULT_API_BASE).trim().replace(/\/$/, "");
  let url;
  try { url = new URL(apiBase); } catch { throw new TypeError("N_INTERNET_API_BASE must be a valid HTTPS URL"); }
  const allowedHosts = options.allowedHosts || ["nkwasibwe-irhcf.onrender.com"];
  if (url.protocol !== "https:" || !allowedHosts.includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new TypeError("N_INTERNET_API_BASE must use HTTPS and an approved API host");
  }
  return Object.freeze({
    nodeId, token, apiBase,
    intervalMs:positiveInteger(env.N_INTERNET_HEARTBEAT_INTERVAL_MS,30000,15000,300000,"heartbeat interval"),
    timeoutMs:positiveInteger(env.N_INTERNET_HEARTBEAT_TIMEOUT_MS,8000,1000,30000,"heartbeat timeout")
  });
}

function createNInternetNodeAgent(options = {}) {
  const config = normalizeConfig(options.env || process.env, { allowedHosts:options.allowedHosts });
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required");
  const now = options.now || (() => new Date());
  const schedule = options.setTimeout || setTimeout;
  const cancel = options.clearTimeout || clearTimeout;
  let timer = null;
  let stopped = true;
  let inFlight = false;
  let failures = 0;
  let lastSuccessAt = null;
  let lastError = null;

  async function heartbeat() {
    if (inFlight) return { skipped:true, reason:"heartbeat_already_in_flight" };
    inFlight = true;
    const controller = new AbortController();
    const timeout = schedule(() => controller.abort(), config.timeoutMs);
    try {
      const response = await fetchImpl(
        config.apiBase + "/api/n-internet/nodes/" + encodeURIComponent(config.nodeId) + "/heartbeat",
        {
          method:"POST",
          headers:{
            Accept:"application/json",
            Authorization:"Bearer " + config.token
          },
          signal:controller.signal
        }
      );
      if (!response || !response.ok) {
        throw new Error("Heartbeat endpoint returned HTTP " + Number(response?.status || 0));
      }
      const body = await response.json().catch(() => ({}));
      if (body.success !== true || body.nodeId !== config.nodeId) {
        throw new Error("Heartbeat response did not confirm this node identity");
      }
      lastSuccessAt = now().toISOString();
      failures = 0;
      lastError = null;
      return Object.freeze({
        success:true,
        nodeId:config.nodeId,
        lastSeenAt:body.lastSeenAt || lastSuccessAt,
        networkForwardingActive:false
      });
    } catch (error) {
      failures += 1;
      lastError = error?.name === "AbortError" ? "heartbeat_timeout" :
        String(error?.message || "heartbeat_failed").slice(0,160);
      throw Object.assign(new Error(lastError), { code:"N_INTERNET_HEARTBEAT_FAILED" });
    } finally {
      cancel(timeout);
      inFlight = false;
    }
  }

  async function runLoop() {
    if (stopped) return;
    try { await heartbeat(); } catch { /* Status is retained without leaking credentials. */ }
    if (stopped) return;
    const delay = failures
      ? Math.min(config.intervalMs * (2 ** Math.min(failures - 1, 4)), 300000)
      : config.intervalMs;
    timer = schedule(runLoop, delay);
  }

  function start() {
    if (!stopped) return false;
    stopped = false;
    timer = schedule(runLoop, 0);
    return true;
  }

  function stop() {
    stopped = true;
    if (timer !== null) cancel(timer);
    timer = null;
  }

  function getStatus() {
    return Object.freeze({
      running:!stopped,
      inFlight,
      failures,
      lastSuccessAt,
      lastError,
      nodeId:config.nodeId,
      networkForwardingActive:false
    });
  }

  return Object.freeze({ heartbeat, start, stop, getStatus });
}

if (require.main === module) {
  try {
    const agent = createNInternetNodeAgent();
    agent.start();
    console.log("[N-INTERNET NODE] Heartbeat agent started. Network forwarding remains disabled.");
    const shutdown = () => {
      agent.stop();
      process.exit(0);
    };
    process.once("SIGINT",shutdown);
    process.once("SIGTERM",shutdown);
  } catch (error) {
    console.error("[N-INTERNET NODE] " + String(error?.message || error));
    process.exitCode = 1;
  }
}

module.exports = { createNInternetNodeAgent, normalizeConfig, DEFAULT_API_BASE };
