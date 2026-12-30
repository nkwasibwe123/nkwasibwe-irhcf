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
