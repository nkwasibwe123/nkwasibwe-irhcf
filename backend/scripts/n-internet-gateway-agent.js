"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DEFAULT_API_BASE = "https://nkwasibwe-irhcf.onrender.com";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,60}$/;
const NODE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INTERFACE_PATTERN = /^[A-Za-z0-9_.-]{1,15}$/;

function readPositiveInteger(value, fallback, min, max) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : fallback;
}

function validateConfig(input = {}) {
  const apiBase = String(input.apiBase || DEFAULT_API_BASE).replace(/\/$/, "");
  let url;
  try { url = new URL(apiBase); } catch { throw new TypeError("N_INTERNET_API_BASE_URL must be a valid HTTPS origin."); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new TypeError("N-Internet agent requires a clean HTTPS API origin.");
  }
  if (!NODE_ID_PATTERN.test(String(input.nodeId || ""))) throw new TypeError("N_INTERNET_NODE_ID must be a UUID.");
  if (!TOKEN_PATTERN.test(String(input.token || ""))) throw new TypeError("N_INTERNET_NODE_TOKEN must be a valid node credential.");
  if (!INTERFACE_PATTERN.test(String(input.interfaceName || ""))) throw new TypeError("N_INTERNET_INTERFACE must be a Linux interface name.");
  return {
    apiBase,
    nodeId: String(input.nodeId),
    token: String(input.token),
    interfaceName: String(input.interfaceName),
    intervalMs: readPositiveInteger(input.intervalMs, 30000, 5000, 300000)
  };
}

async function readLinuxInterfaceCounters(interfaceName, sysClassNet = "/sys/class/net") {
  if (!INTERFACE_PATTERN.test(String(interfaceName || ""))) throw new TypeError("Invalid network interface name.");
  const base = path.join(sysClassNet, interfaceName, "statistics");
  const [rxText, txText] = await Promise.all([
    fs.readFile(path.join(base, "rx_bytes"), "utf8"),
    fs.readFile(path.join(base, "tx_bytes"), "utf8")
  ]);
  const rxBytes = Number(rxText.trim());
  const txBytes = Number(txText.trim());
  if (!Number.isSafeInteger(rxBytes) || rxBytes < 0 || !Number.isSafeInteger(txBytes) || txBytes < 0) {
    throw new RangeError("Linux interface counters are invalid or exceed safe integer precision.");
  }
  return { rxBytes, txBytes };
}

function createGatewayAgent(input = {}, deps = {}) {
  const config = validateConfig(input);
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const readCounters = deps.readCounters || (() => readLinuxInterfaceCounters(config.interfaceName));
  const now = deps.now || (() => new Date());
  const sessionId = deps.sessionId || randomUUID();
  if (typeof fetchImpl !== "function" || typeof readCounters !== "function") throw new TypeError("Fetch and interface counter providers are required.");
  let baseline = null;
  let sequence = 0;
  let stopped = false;
  let timer = null;

  async function post(endpoint, body) {
    const response = await fetchImpl(config.apiBase + endpoint, {
      method: "POST",
      headers: { authorization: "Bearer " + config.token, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      const error = new Error("N-Internet API rejected agent request with HTTP " + response.status + ".");
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  async function runOnce() {
    if (stopped) return { stopped:true };
    await post("/api/n-internet/nodes/" + config.nodeId + "/heartbeat", {});
    const counters = await readCounters();
    if (!baseline) baseline = { ...counters };
    if (counters.rxBytes < baseline.rxBytes || counters.txBytes < baseline.txBytes) {
      const error = new Error("Interface counters reset during this agent session; refusing inaccurate metering.");
      error.code = "N_INTERNET_COUNTER_RESET";
      throw error;
    }
    const rxBytes = counters.rxBytes - baseline.rxBytes;
    const txBytes = counters.txBytes - baseline.txBytes;
    if (!Number.isSafeInteger(rxBytes + txBytes)) throw new RangeError("Session byte counters exceed safe integer precision.");
    const nextSequence = sequence + 1;
    const result = await post("/api/n-internet/gateway-agents/" + config.nodeId + "/meters", {
      sessionId,
      sequence: nextSequence,
      capturedAt: now().toISOString(),
      rxBytes,
      txBytes
    });
    sequence = nextSequence;
    return { heartbeat:true, meterAccepted:true, sequence, totalBytes:rxBytes + txBytes, providerReconciled:result?.providerReconciled === true };
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(async () => {
      try {
        const result = await runOnce();
        if (deps.onStatus) deps.onStatus({ state:"running", ...result });
      } catch (error) {
        const fatal = error.status === 401 || error.status === 403 || error.status === 400 ||
          error.status === 409 || error.code === "N_INTERNET_COUNTER_RESET";
        if (deps.onStatus) deps.onStatus({ state:fatal ? "stopped" : "retrying", errorCode:error.code || "AGENT_REQUEST_FAILED", httpStatus:error.status || null });
        if (fatal) { stop(); return; }
      }
      schedule();
    }, config.intervalMs);
    timer.unref?.();
  }

  function start() {
    if (stopped) throw new Error("A stopped N-Internet agent cannot be restarted; create a new session.");
    if (!timer) schedule();
    return { sessionId, intervalMs:config.intervalMs };
  }

  function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
  }

  return { start, stop, runOnce, getState:() => ({ stopped, sequence, sessionId, baseline:baseline ? { ...baseline } : null }) };
}

function main(env = process.env) {
  const agent = createGatewayAgent({
    apiBase:env.N_INTERNET_API_BASE_URL || DEFAULT_API_BASE,
    nodeId:env.N_INTERNET_NODE_ID,
    token:env.N_INTERNET_NODE_TOKEN,
    interfaceName:env.N_INTERNET_INTERFACE,
    intervalMs:env.N_INTERNET_AGENT_INTERVAL_MS
  }, {
    onStatus(status) {
      // Never log credentials, authorization headers, or full request bodies.
      process.stdout.write(JSON.stringify({ at:new Date().toISOString(), ...status }) + "\n");
    }
  });
  const started = agent.start();
  process.stdout.write(JSON.stringify({ state:"started", sessionId:started.sessionId, intervalMs:started.intervalMs }) + "\n");
  const shutdown = () => { agent.stop(); process.exitCode = 0; };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (require.main === module) {
  try { main(); } catch (error) {
    process.stderr.write("N-Internet gateway agent configuration failed: " + String(error.message || error) + "\n");
    process.exitCode = 1;
  }
}

module.exports = { createGatewayAgent, readLinuxInterfaceCounters, validateConfig };
