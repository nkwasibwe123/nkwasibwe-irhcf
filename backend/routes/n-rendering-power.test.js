"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createNRenderingPowerRouter } = require("./n-rendering-power");
const { encryptJson } = require("../core/secure-credentials");

function makeHarness({ userId = "owner-1", ownerUserId = "owner-1", fetchImpl } = {}) {
  const rows = new Map();
  const calls = [];
  const pool = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/INSERT INTO irhcf_n_rendering_power_connections/i.test(sql)) {
        rows.set(values[0], { encrypted_credentials: values[1], workspace_id: values[2], workspace_name: values[3] });
        return { rows: [] };
      }
      if (/SELECT encrypted_credentials/i.test(sql)) {
        const row = rows.get(values[0]);
        return { rows: row ? [row] : [] };
      }
      if (/DELETE FROM irhcf_n_rendering_power_connections/i.test(sql)) {
        rows.delete(values[0]);
        return { rows: [] };
      }
      throw new Error("Unexpected SQL in test: " + sql);
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool,
    authenticateToken: (req, res, next) => { req.user = { id: userId }; next(); },
    ownerUserId,
    fetchImpl
  }));
  return { app, rows, calls };
}

async function request(app, path, options = {}) {
  const server = app.listen(0);
  try {
    const address = server.address();
    const response = await fetch("http://127.0.0.1:" + address.port + path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) }
    });
    const raw = await response.text();
    return { status: response.status, json: async () => raw ? JSON.parse(raw) : {} };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test("Render connection is owner-only and never returns the API key", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://api.render.com/v1/owners?limit=100");
    assert.equal(options.headers.Authorization, "Bearer render_test_api_key_1234567890");
    return new Response(JSON.stringify([{ owner: { id: "tea-test", name: "Test Workspace" } }]), { status: 200 });
  };
  const { app, rows } = makeHarness({ fetchImpl });
  const connected = await request(app, "/connect", { method: "POST", body: JSON.stringify({ apiKey: "render_test_api_key_1234567890" }) });
  assert.equal(connected.status, 200);
  const connectedBody = await connected.json();
  assert.equal(connectedBody.connected, true);
  assert.equal(connectedBody.workspace.id, "tea-test");
  assert.equal(JSON.stringify(connectedBody).includes("render_test_api_key"), false);
  assert.equal(rows.size, 1);
  const status = await request(app, "/status");
  assert.equal((await status.json()).connected, true);
});

test("inventory loads resource types and strips secret-shaped fields", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const rows = new Map([["owner-1", {
    encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }),
    workspace_id: "tea-test",
    workspace_name: "Test Workspace"
  }]]);
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: rows.get(values[0]) ? [rows.get(values[0])] : [] };
      throw new Error("Unexpected SQL");
    }
  };
  const fetchImpl = async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/services")) return new Response(JSON.stringify([{ service: { id: "srv-1", name: "api", envVars: [{ key: "SECRET", value: "hidden" }] } }]), { status: 200 });
    return new Response("[]", { status: 200 });
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", fetchImpl
  }));
  const response = await request(app, "/inventory");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.resources.services.items[0].id, "srv-1");
  assert.equal("envVars" in body.resources.services.items[0], false);
  assert.equal(body.totalResources, 1);
});

test("non-owner is rejected before reading or mutating connection state", async () => {
  const { app, calls } = makeHarness({ userId: "other-user", ownerUserId: "owner-1", fetchImpl: async () => { throw new Error("must not call provider"); } });
  const response = await request(app, "/status");
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
});

test("connect fails closed when credential encryption key is absent", async () => {
  delete process.env.IRHCF_CREDENTIALS_KEY;
  const { app } = makeHarness({ fetchImpl: async () => { throw new Error("must not call provider"); } });
  const response = await request(app, "/connect", { method: "POST", body: JSON.stringify({ apiKey: "render_test_api_key_1234567890" }) });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "CREDENTIAL_KEY_MISSING");
});
