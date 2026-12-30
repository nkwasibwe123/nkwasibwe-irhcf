"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetNodeAgent, readAgentConfig } = require("./n-internet-node-agent");

const config = Object.freeze({
  baseUrl: "https://example.com/api/n-internet",
  nodeId: "123e4567-e89b-42d3-a456-426614174000",
  token: "A".repeat(43),
  intervalMs: 30000
});

test("agent config requires HTTPS, valid node identity and bounded heartbeat interval", () => {
  assert.equal(readAgentConfig({
    N_INTERNET_CONTROL_URL: config.baseUrl,
    N_INTERNET_NODE_ID: config.nodeId,
    N_INTERNET_NODE_TOKEN: config.token
  }).intervalMs, 30000);
  assert.throws(() => readAgentConfig({
    N_INTERNET_CONTROL_URL: "http://example.com/api/n-internet",
    N_INTERNET_NODE_ID: config.nodeId,
    N_INTERNET_NODE_TOKEN: config.token
  }), /HTTPS/);
  assert.throws(() => readAgentConfig({
    N_INTERNET_CONTROL_URL: config.baseUrl,
    N_INTERNET_NODE_ID: "../bad",
    N_INTERNET_NODE_TOKEN: config.token
  }), /UUID/);
  assert.throws(() => readAgentConfig({
    N_INTERNET_CONTROL_URL: config.baseUrl,
    N_INTERNET_NODE_ID: config.nodeId,
    N_INTERNET_NODE_TOKEN: config.token,
    N_INTERNET_HEARTBEAT_INTERVAL_MS: "1000"
  }), RangeError);
});

test("agent sends authenticated heartbeat without exposing token in result", async () => {
  let request;
  const agent = createNInternetNodeAgent({
    config,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ success: true, nodeId: config.nodeId, state: "active" }) };
    },
    now: () => new Date("2026-12-30T19:00:00.000Z")
  });
  const result = await agent.heartbeat();
  assert.equal(result.state, "online");
  assert.equal(result.nodeState, "active");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer " + config.token);
  assert.equal(JSON.stringify(result).includes(config.token), false);
  assert.equal(agent.status().state, "online");
});

test("agent fails closed on rejected, mismatched or failed heartbeat", async () => {
  const agent = createNInternetNodeAgent({
    config,
    fetchImpl: async () => ({ ok: true, json: async () => ({ success: true, nodeId: "wrong" }) })
  });
  const result = await agent.heartbeat();
  assert.equal(result.state, "offline_or_unverified");
  assert.equal(result.failures, 1);
});

test("stopped agent does not initiate additional heartbeat requests", async () => {
  let calls = 0;
  const agent = createNInternetNodeAgent({
    config,
    fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ success: true, nodeId: config.nodeId, state: "active" }) }; }
  });
  agent.stop();
  const result = await agent.heartbeat();
  assert.equal(calls, 0);
  assert.equal(result.state, "not_started");
});

test("agent starts an immediate heartbeat and schedules bounded periodic heartbeats", async () => {
  let calls = 0;
  let nextTimer = null;
  const cleared = [];
  const agent = createNInternetNodeAgent({
    config,
    fetchImpl: async () => {
      calls++;
      return { ok: true, json: async () => ({ success: true, nodeId: config.nodeId, state: "active" }) };
    },
    setTimeoutImpl: (callback, delay) => {
      const handle = { callback, delay };
      nextTimer = handle;
      return handle;
    },
    clearTimeoutImpl: handle => { cleared.push(handle); }
  });
  const started = await agent.start();
  assert.equal(started.state, "online");
  assert.equal(calls, 1);
  assert.equal(nextTimer.delay, config.intervalMs);
  assert.equal(agent.status().running, true);
  const scheduled = nextTimer;
  await scheduled.callback();
  assert.equal(calls, 2);
  assert.equal(nextTimer.delay, config.intervalMs);
  agent.stop();
  assert.equal(agent.status().running, false);
  assert.equal(agent.status().stopped, true);
  assert.ok(cleared.length >= 1);
});

test("agent stop clears scheduled work and aborts an in-flight heartbeat", async () => {
  let scheduled;
  let signal;
  const agent = createNInternetNodeAgent({
    config,
    fetchImpl: (_url, options) => {
      signal = options.signal;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
    setTimeoutImpl: (callback, delay) => {
      const handle = { callback, delay };
      scheduled = handle;
      return handle;
    },
    clearTimeoutImpl: () => {}
  });
  const pending = agent.heartbeat();
  await Promise.resolve();
  agent.stop();
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(agent.status().stopped, true);
  await assert.rejects(() => agent.start(), /cannot be restarted/);
});

test("Linux service entrypoint is importable and unit is least-privilege", async () => {
  const path = require("node:path");
  const fs = require("node:fs/promises");
  const entrypoint = require("../scripts/n-internet-node-agent");
  assert.equal(typeof entrypoint.runNodeAgent, "function");
  const unitPath = path.resolve(__dirname, "../../deploy/systemd/nkwasibwe-n-internet-node-agent.service");
  const unit = await fs.readFile(unitPath, "utf8");
  assert.match(unit, /^User=n-internet$/m);
  assert.match(unit, /^NoNewPrivileges=true$/m);
  assert.match(unit, /^CapabilityBoundingSet=$/m);
  assert.doesNotMatch(unit, /^User=root$/m);
  assert.doesNotMatch(unit, /CAP_NET_ADMIN/);
});

test("service entrypoint rejects missing credentials without starting a process", () => {
  const { runNodeAgent } = require("../scripts/n-internet-node-agent");
  assert.throws(() => runNodeAgent({ env: {} }), /N_INTERNET_CONTROL_URL/);
});

test("agent permanently stops scheduling when the control plane rejects a revoked node token", async () => {
  let calls = 0;
  let scheduled = null;
  const agent = createNInternetNodeAgent({
    config,
    fetchImpl: async () => {
      calls++;
      return { ok: false, status: 401, json: async () => ({ success: false, code: "N_INTERNET_NODE_AUTH_INVALID" }) };
    },
    setTimeoutImpl: (callback, delay) => {
      scheduled = { callback, delay };
      return scheduled;
    },
    clearTimeoutImpl: () => { scheduled = null; }
  });
  const result = await agent.start();
  assert.equal(result.state, "revoked_or_unauthorized");
  assert.equal(agent.status().stopped, true);
  assert.equal(agent.status().running, false);
  assert.equal(scheduled, null);
  const after = await agent.heartbeat();
  assert.equal(after.state, "revoked_or_unauthorized");
  assert.equal(calls, 1);
});
