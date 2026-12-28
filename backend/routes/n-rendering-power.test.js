"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createNRenderingPowerRouter } = require("./n-rendering-power");
const { encryptJson } = require("../core/secure-credentials");

function makeHarness({ userId = "owner-1", ownerUserId = "owner-1", ownerDbUserId = userId, fetchImpl, seedConnection = false } = {}) {
  const rows = new Map();
  if (seedConnection) rows.set(userId, {
    encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }),
    workspace_id: "tea-test",
    workspace_name: "Test Workspace"
  });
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
    ownerDbUserId,
    fetchImpl
  }));
  return { app, rows, calls };
}

async function request(app, path, options = {}) {
  const server = app.listen(0);
  try {
    const address = server.address();
    const response = await fetch("http://127.0.0.1:" + address.port + "/api/n-rendering-power" + path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) }
    });
    const raw = await response.text();
    return { status: response.status, json: async () => raw ? JSON.parse(raw) : {} };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test("sanitizer removes nested provider credentials and preserves safe metadata", () => {
  const { sanitize } = require("./n-rendering-power");
  const input = {
    id: "srv-safe",
    name: "api",
    apiKey: "hidden",
    accessKey: "hidden",
    authorization: "Bearer hidden",
    nested: {
      clientSecret: "hidden",
      accessToken: "hidden",
      password: "hidden",
      region: "frankfurt"
    },
    labels: [{ name: "production", secretValue: "hidden" }]
  };
  assert.deepEqual(sanitize(input), {
    id: "srv-safe",
    name: "api",
    nested: { region: "frankfurt" },
    labels: [{ name: "production" }]
  });
});

test("workspace lookup returns safe choices without persisting the API key", async () => {
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://api.render.com/v1/owners?limit=100");
    assert.equal(options.headers.Authorization, "Bearer render_test_api_key_1234567890");
    return new Response(JSON.stringify([
      { owner: { id: "tea-one", name: "Workspace One", apiKey: "must-not-return" } },
      { owner: { id: "tea-two", name: "Workspace Two", credential: "must-not-return" } }
    ]), { status: 200 });
  };
  const { app, rows } = makeHarness({ fetchImpl });
  const response = await request(app, "/workspaces", {
    method: "POST",
    body: JSON.stringify({ apiKey: "render_test_api_key_1234567890" })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.workspaces, [
    { id: "tea-one", name: "Workspace One" },
    { id: "tea-two", name: "Workspace Two" }
  ]);
  assert.equal(JSON.stringify(body).includes("must-not-return"), false);
  assert.equal(rows.size, 0);
});

test("connect stores only the explicitly selected Render workspace", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const fetchImpl = async () => new Response(JSON.stringify([
    { owner: { id: "tea-one", name: "Workspace One" } },
    { owner: { id: "tea-two", name: "Workspace Two" } }
  ]), { status: 200 });
  const { app, rows } = makeHarness({ fetchImpl });
  const response = await request(app, "/connect", {
    method: "POST",
    body: JSON.stringify({ apiKey: "render_test_api_key_1234567890", workspaceId: "tea-two" })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).workspace.id, "tea-two");
  assert.equal(rows.get("owner-1").workspace_id, "tea-two");
});

test("connect requires explicit workspace choice when API key exposes multiple workspaces", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const fetchImpl = async () => new Response(JSON.stringify([
    { owner: { id: "tea-one", name: "Workspace One" } },
    { owner: { id: "tea-two", name: "Workspace Two" } }
  ]), { status: 200 });
  const { app, rows } = makeHarness({ fetchImpl });
  const response = await request(app, "/connect", {
    method: "POST",
    body: JSON.stringify({ apiKey: "render_test_api_key_1234567890" })
  });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, "RENDER_WORKSPACE_SELECTION_REQUIRED");
  assert.equal(body.workspaces.length, 2);
  assert.equal(rows.size, 0);
});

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
    if (path.endsWith("/services")) return new Response(JSON.stringify([{ service: { id: "srv-1", name: "api", apiKey: "hidden-api-key", credential: "hidden-credential", envVars: [{ key: "SECRET", value: "hidden" }] } }]), { status: 200 });
    return new Response("[]", { status: 200 });
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl
  }));
  const response = await request(app, "/inventory");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.resources.services.items[0].id, "srv-1");
  assert.equal("envVars" in body.resources.services.items[0], false);
  assert.equal("apiKey" in body.resources.services.items[0], false);
  assert.equal("credential" in body.resources.services.items[0], false);
  assert.equal(body.totalResources, 1);
});

test("owner authorization uses the internal database principal while retaining the external owner identity", async () => {
  const { app } = makeHarness({
    userId: "7",
    ownerUserId: "1200680182921081",
    ownerDbUserId: "7",
    fetchImpl: async () => { throw new Error("status must not call provider"); }
  });
  const response = await request(app, "/status");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).connected, false);
});

test("non-owner is rejected before reading or mutating connection state", async () => {
  const { app, calls } = makeHarness({ userId: "other-user", ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl: async () => { throw new Error("must not call provider"); } });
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

test("deploy history is read-only and redacts secret-shaped fields", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const fetchImpl = async url => {
    assert.equal(new URL(url).pathname, "/v1/services/srv-1234567890abcd123456/deploys");
    return new Response(JSON.stringify([{ deploy: { id: "dep-1", status: "live", secretValue: "must-not-leak" } }]), { status: 200 });
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl
  }));
  const response = await request(app, "/service/srv-1234567890abcd123456/deploys");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.deploys[0].status, "live");
  assert.equal("secretValue" in body.deploys[0], false);
});

test("observability reads bounded metrics and logs for a resource", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const seen = [];
  const fetchImpl = async url => {
    const parsed = new URL(url);
    seen.push(parsed.pathname);
    if (parsed.pathname === "/v1/logs") return new Response(JSON.stringify({ hasMore: false, logs: [{ id: "log-1", message: "service started", timestamp: "2026-12-28T00:00:00Z" }] }), { status: 200 });
    return new Response(JSON.stringify([{ labels: [], values: [{ timestamp: "2026-12-28T00:00:00Z", value: 12 }], unit: "percent" }]), { status: 200 });
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl
  }));
  const response = await request(app, "/observability?resourceId=srv-1234567890abcd123456");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.resourceId, "srv-1234567890abcd123456");
  assert.equal(body.metrics.cpu[0].values[0].value, 12);
  assert.equal(body.logs.logs[0].message, "service started");
  assert.deepEqual(seen.sort(), ["/v1/logs", "/v1/metrics/cpu", "/v1/metrics/http-latency", "/v1/metrics/memory"].sort());
});

test("observability rejects malformed resource IDs before contacting Render", async () => {
  const { app } = makeHarness({ fetchImpl: async () => { throw new Error("must not call provider"); } });
  const response = await request(app, "/observability?resourceId=https://example.com");
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "INVALID_RESOURCE_ID");
});


test("deploy action requires typed owner confirmation and only targets a verified free service", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const serviceId = "srv-1234567890abcd123456";
  const seen = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    seen.push({ path: parsed.pathname, method: options.method || "GET", body: options.body || null });
    if (parsed.pathname === "/v1/services/" + serviceId) {
      return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", type: "web_service", plan: "free", name: "api" }), { status: 200 });
    }
    if (parsed.pathname === "/v1/services/" + serviceId + "/deploys") {
      return new Response(JSON.stringify({ id: "dep-1", status: "created", secretValue: "must-not-leak" }), { status: 201 });
    }
    throw new Error("Unexpected Render API request: " + parsed.pathname);
  };
  const { app } = makeHarness({ seedConnection: true, fetchImpl });
  const response = await request(app, "/service/" + serviceId + "/actions", {
    method: "POST",
    body: JSON.stringify({ action: "deploy", confirmation: "DEPLOY " + serviceId })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.action, "deploy");
  assert.equal(body.result.id, "dep-1");
  assert.equal("secretValue" in body.result, false);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].method, "POST");
  assert.deepEqual(JSON.parse(seen[1].body), { clearCache: "do_not_clear" });
});

test("restart action is blocked for paid or unverified services and for other workspaces", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const serviceId = "srv-1234567890abcd123456";
  for (const item of [
    { service: { id: serviceId, ownerId: "tea-test", type: "web_service", plan: "starter" }, expectedStatus: 409 },
    { service: { id: serviceId, ownerId: "tea-other", type: "web_service", plan: "free" }, expectedStatus: 404 },
    { service: { id: serviceId, ownerId: "tea-test", type: "cron_job", plan: "free" }, expectedStatus: 409 }
  ]) {
    const service = item.service;
    let actionCalled = false;
    const fetchImpl = async (url, options = {}) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/v1/services/" + serviceId) return new Response(JSON.stringify(service), { status: 200 });
      if (parsed.pathname.endsWith("/restart")) { actionCalled = true; return new Response("{}", { status: 200 }); }
      throw new Error("Unexpected Render API request: " + parsed.pathname);
    };
    const { app } = makeHarness({ seedConnection: true, fetchImpl });
    const response = await request(app, "/service/" + serviceId + "/actions", {
      method: "POST",
      body: JSON.stringify({ action: "restart", confirmation: "RESTART " + serviceId })
    });
    assert.equal(response.status, item.expectedStatus);
    assert.equal(actionCalled, false);
  }
});

test("service action rejects missing or incorrect typed confirmation before calling Render", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  let called = false;
  const { app } = makeHarness({
    seedConnection: true,
    fetchImpl: async () => { called = true; throw new Error("Render must not be called"); }
  });
  const response = await request(app, "/service/srv-1234567890abcd123456/actions", {
    method: "POST",
    body: JSON.stringify({ action: "restart", confirmation: "yes" })
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "RENDER_ACTION_CONFIRMATION_REQUIRED");
  assert.equal(called, false);
});



test("deploy action requires typed owner confirmation and only targets a verified free service", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const serviceId = "srv-1234567890abcd123456";
  const seen = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    seen.push({ path: parsed.pathname, method: options.method || "GET", body: options.body || null });
    if (parsed.pathname === "/v1/services/" + serviceId) {
      return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", type: "web_service", plan: "free", name: "api" }), { status: 200 });
    }
    if (parsed.pathname === "/v1/services/" + serviceId + "/deploys") {
      return new Response(JSON.stringify({ id: "dep-1", status: "created", secretValue: "must-not-leak" }), { status: 201 });
    }
    throw new Error("Unexpected Render API request: " + parsed.pathname);
  };
  const { app } = makeHarness({ seedConnection: true, fetchImpl });
  const response = await request(app, "/service/" + serviceId + "/actions", {
    method: "POST",
    body: JSON.stringify({ action: "deploy", confirmation: "DEPLOY " + serviceId })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.action, "deploy");
  assert.equal(body.result.id, "dep-1");
  assert.equal("secretValue" in body.result, false);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].method, "POST");
  assert.deepEqual(JSON.parse(seen[1].body), { clearCache: "do_not_clear" });
});

test("restart action is blocked for paid, other-workspace and cron services", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const serviceId = "srv-1234567890abcd123456";
  for (const item of [
    { service: { id: serviceId, ownerId: "tea-test", type: "web_service", plan: "starter" }, expectedStatus: 409 },
    { service: { id: serviceId, ownerId: "tea-other", type: "web_service", plan: "free" }, expectedStatus: 404 },
    { service: { id: serviceId, ownerId: "tea-test", type: "cron_job", plan: "free" }, expectedStatus: 409 }
  ]) {
    const service = item.service;
    let actionCalled = false;
    const fetchImpl = async (url, options = {}) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/v1/services/" + serviceId) return new Response(JSON.stringify(service), { status: 200 });
      if (parsed.pathname.endsWith("/restart")) { actionCalled = true; return new Response("{}", { status: 200 }); }
      throw new Error("Unexpected Render API request: " + parsed.pathname);
    };
    const { app } = makeHarness({ seedConnection: true, fetchImpl });
    const response = await request(app, "/service/" + serviceId + "/actions", {
      method: "POST",
      body: JSON.stringify({ action: "restart", confirmation: "RESTART " + serviceId })
    });
    assert.equal(response.status, item.expectedStatus);
    assert.equal(actionCalled, false);
  }
});

test("service action rejects missing or incorrect typed confirmation before calling Render", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  let called = false;
  const { app } = makeHarness({
    seedConnection: true,
    fetchImpl: async () => { called = true; throw new Error("Render must not be called"); }
  });
  const response = await request(app, "/service/srv-1234567890abcd123456/actions", {
    method: "POST",
    body: JSON.stringify({ action: "restart", confirmation: "yes" })
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "RENDER_ACTION_CONFIRMATION_REQUIRED");
  assert.equal(called, false);
});


test("restart action succeeds only after the exact service-specific confirmation", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const serviceId = "srv-1234567890abcd123456";
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname, method: options.method || "GET" });
    if (parsed.pathname === "/v1/services/" + serviceId) {
      return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", type: "web_service", plan: "free", name: "api" }), { status: 200 });
    }
    if (parsed.pathname === "/v1/services/" + serviceId + "/restart") return new Response("{}", { status: 200 });
    throw new Error("Unexpected Render API request: " + parsed.pathname);
  };
  const { app } = makeHarness({ seedConnection: true, fetchImpl });
  const response = await request(app, "/service/" + serviceId + "/actions", {
    method: "POST",
    body: JSON.stringify({ action: "restart", confirmation: "RESTART " + serviceId })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).action, "restart");
  assert.deepEqual(calls.map(item => item.path), ["/v1/services/" + serviceId, "/v1/services/" + serviceId + "/restart"]);
});
