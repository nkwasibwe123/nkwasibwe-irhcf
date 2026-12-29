"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createNRenderingPowerRouter } = require("./n-rendering-power");
const { encryptJson } = require("../core/secure-credentials");

function makeHarness({ userId = "owner-1", ownerUserId = "owner-1", ownerDbUserId = ownerUserId, fetchImpl } = {}) {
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

test("Render connection requires explicit workspace selection and never returns the API key", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const fetchImpl = async (url, options) => {
    assert.equal(url, "https://api.render.com/v1/owners?limit=100");
    assert.equal(options.headers.Authorization, "Bearer render_test_api_key_1234567890");
    return new Response(JSON.stringify([
      { owner: { id: "tea-test", name: "Test Workspace" } },
      { owner: { id: "tea-second", name: "Second Workspace" } }
    ]), { status: 200 });
  };
  const { app, rows } = makeHarness({ fetchImpl });
  const missingSelection = await request(app, "/connect", { method: "POST", body: JSON.stringify({ apiKey: "render_test_api_key_1234567890" }) });
  assert.equal(missingSelection.status, 409);
  const selectionBody = await missingSelection.json();
  assert.equal(selectionBody.code, "RENDER_WORKSPACE_SELECTION_REQUIRED");
  assert.deepEqual(selectionBody.workspaces, [
    { id: "tea-test", name: "Test Workspace" },
    { id: "tea-second", name: "Second Workspace" }
  ]);
  assert.equal(rows.size, 0);

  const connected = await request(app, "/connect", {
    method: "POST",
    body: JSON.stringify({ apiKey: "render_test_api_key_1234567890", workspaceId: "tea-second" })
  });
  assert.equal(connected.status, 200);
  const connectedBody = await connected.json();
  assert.equal(connectedBody.connected, true);
  assert.equal(connectedBody.workspace.id, "tea-second");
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
    const parsed = new URL(url);
    const path = parsed.pathname;
    if (path.endsWith("/services")) return new Response(JSON.stringify([{ service: { id: "srv-1", name: "api", envVars: [{ key: "SECRET", value: "hidden" }] } }]), { status: 200 });
    if (path.endsWith("/projects")) return new Response(JSON.stringify([{ project: { id: "prj-1234567890", name: "Test project" } }]), { status: 200 });
    if (path.endsWith("/environments")) {
      assert.equal(parsed.searchParams.get("projectId"), "prj-1234567890");
      return new Response(JSON.stringify([{ environment: { id: "evn-1234567890", name: "production", projectId: "prj-1234567890" } }]), { status: 200 });
    }
    if (path.endsWith("/build-sources")) return new Response(JSON.stringify([{ buildSource: { id: "bld-1234567890", name: "shared-build", envVars: [{ key: "SECRET", value: "hidden" }] } }]), { status: 200 });
    if (path.endsWith("/dedicated-ips")) { assert.equal(parsed.searchParams.get("ownerId"), "tea-test"); assert.equal(parsed.searchParams.has("limit"), false); return new Response(JSON.stringify([{ id: "dip-1234567890", status: "RUNNING", ips: ["192.0.2.1"] }]), { status: 200 }); }
    if (path.endsWith("/maintenance")) { assert.equal(parsed.searchParams.get("ownerId"), "tea-test"); assert.equal(parsed.searchParams.has("limit"), false); return new Response(JSON.stringify([{ id: "mrn-12345678901234567890", state: "scheduled" }]), { status: 200 }); }
    if (path.endsWith("/webhooks")) return new Response(JSON.stringify([{ webhook: { id: "whk-12345678901234567890", name: "deploy-events", secret: "private-secret", url: "https://example.org/hook" } }]), { status: 200 });
    if (path.endsWith("/registrycredentials")) return new Response(JSON.stringify([{ registryCredential: { id: "rcg-1234567890", name: "docker", authToken: "private-token", username: "user" } }]), { status: 200 });
    if (path.endsWith("/sandboxes")) return new Response(JSON.stringify([{ sandbox: { id: "sbx-1234567890123456789012345", name: "test-agent", status: "suspended", sandboxGroupId: "sbg-12345678901234567890", env: { API_KEY: "private" }, command: "echo private" } }]), { status: 200 });
    if (path.endsWith("/sandbox-groups")) return new Response(JSON.stringify([{ sandboxGroup: { id: "sbg-12345678901234567890", name: "agents", region: "frankfurt", isDefault: true, concurrencyLimit: 2, credentials: ["private"] } }]), { status: 200 });
    if (path.endsWith("/notification-settings/overrides")) return new Response(JSON.stringify([{ notificationOverride: { serviceId: "srv-1", notificationsToSend: "failure" } }]), { status: 200 });
    if (path.endsWith("/notification-settings/owners/tea-test")) return new Response(JSON.stringify({ ownerId: "tea-test", emailEnabled: true, notificationsToSend: "failure" }), { status: 200 });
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
  assert.equal(body.resources.environments.items[0].name, "production");
  assert.equal(body.resources.buildSources.items[0].id, "bld-1234567890");
  assert.equal("envVars" in body.resources.buildSources.items[0], false);
  assert.equal(body.resources.dedicatedIPs.items[0].status, "RUNNING");
  assert.equal(body.resources.maintenance.items[0].state, "scheduled");
  assert.equal("secret" in body.resources.webhooks.items[0], false);
  assert.equal("url" in body.resources.webhooks.items[0], false);
  assert.equal(body.resources.webhooks.items[0].urlHost, "example.org");
  assert.equal("authToken" in body.resources.registryCredentials.items[0], false);
  assert.equal(body.resources.notificationSettings.items[0].emailEnabled, true);
  assert.equal(body.resources.notificationOverrides.items[0].notificationsToSend, "failure");
  assert.equal(body.resources.sandboxes.items[0].status, "suspended");
  assert.equal("env" in body.resources.sandboxes.items[0], false);
  assert.equal("command" in body.resources.sandboxes.items[0], false);
  assert.equal(body.resources.sandboxGroups.items[0].concurrencyLimit, 2);
  assert.equal("credentials" in body.resources.sandboxGroups.items[0], false);
  assert.equal(body.totalResources, 12);
});

test("non-owner is rejected before reading or mutating connection state", async () => {
  const { app, calls } = makeHarness({ userId: "other-user", ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl: async () => { throw new Error("must not call provider"); } });
  const response = await request(app, "/status");
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
});

test("Owner authorization matches the internal database principal, not the external Owner identity", async () => {
  const { app: validApp } = makeHarness({
    userId: "db-owner-42",
    ownerUserId: "external-owner-9",
    ownerDbUserId: "db-owner-42",
    fetchImpl: async () => { throw new Error("status must not call Render"); }
  });
  const valid = await request(validApp, "/status");
  assert.equal(valid.status, 200);

  const { app: invalidApp, calls } = makeHarness({
    userId: "external-owner-9",
    ownerUserId: "external-owner-9",
    ownerDbUserId: "db-owner-42",
    fetchImpl: async () => { throw new Error("non-owner must not call Render"); }
  });
  const invalid = await request(invalidApp, "/status");
  assert.equal(invalid.status, 403);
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
    const parsed = new URL(url);
    if (parsed.pathname === "/v1/services/srv-1234567890abcd123456") {
      return new Response(JSON.stringify({ id: "srv-1234567890abcd123456", ownerId: "tea-test" }), { status: 200 });
    }
    assert.equal(parsed.pathname, "/v1/services/srv-1234567890abcd123456/deploys");
    assert.equal(parsed.searchParams.get("limit"), "20");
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
    if (parsed.pathname === "/v1/services/srv-1234567890abcd123456") {
      return new Response(JSON.stringify({ id: "srv-1234567890abcd123456", ownerId: "tea-test" }), { status: 200 });
    }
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
  assert.deepEqual(seen.sort(), ["/v1/logs", "/v1/metrics/cpu", "/v1/metrics/http-latency", "/v1/metrics/memory", "/v1/services/srv-1234567890abcd123456"].sort());
});

test("observability rejects malformed resource IDs before contacting Render", async () => {
  const { app } = makeHarness({ fetchImpl: async () => { throw new Error("must not call provider"); } });
  const response = await request(app, "/observability?resourceId=https://example.com");
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "INVALID_RESOURCE_ID");
});


test("service action requires exact confirmation before contacting Render", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  let providerCalls = 0;
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl: async () => { providerCalls += 1; throw new Error("must not contact Render"); }
  }));
  const response = await request(app, "/service/srv-1234567890abcd123456/actions", {
    method: "POST", body: JSON.stringify({ action: "deploy", confirmation: "yes" })
  });
  assert.equal(response.status, 428);
  assert.equal((await response.json()).code, "EXPLICIT_CONFIRMATION_REQUIRED");
  assert.equal(providerCalls, 0);
});

test("service action verifies workspace ownership before sending deploy", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const auditOutcomes = [];
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      if (/INSERT INTO irhcf_n_rendering_power_action_audit/i.test(sql)) { auditOutcomes.push(values[6]); return { rows: [] }; }
      throw new Error("Unexpected SQL");
    }
  };
  const seen = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      const parsed = new URL(url);
      seen.push({ path: parsed.pathname, method: options.method || "GET", body: options.body });
      if (parsed.pathname === "/v1/services/srv-1234567890abcd123456") {
        return new Response(JSON.stringify({ id: "srv-1234567890abcd123456", ownerId: "tea-test", name: "staging-api", plan: "free" }), { status: 200 });
      }
      if (parsed.pathname === "/v1/services/srv-1234567890abcd123456/deploys") {
        return new Response(JSON.stringify({ id: "dep-new", status: "build_in_progress" }), { status: 201 });
      }
      throw new Error("Unexpected Render request: " + parsed.pathname);
    }
  }));
  const serviceId = "srv-1234567890abcd123456";
  const response = await request(app, "/service/" + serviceId + "/actions", {
    method: "POST",
    body: JSON.stringify({ action: "deploy", confirmation: "CONFIRM DEPLOY " + serviceId })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.action, "deploy");
  assert.deepEqual(seen.map(item => item.path), [
    "/v1/services/" + serviceId,
    "/v1/services/" + serviceId + "/deploys"
  ]);
  assert.deepEqual(JSON.parse(seen[1].body), { clearCache: "do_not_clear" });
  assert.deepEqual(auditOutcomes, ["requested", "accepted"]);
});

test("service actions reject resources outside the connected workspace", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  let actionSent = false;
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      if ((options.method || "GET") === "POST") actionSent = true;
      return new Response(JSON.stringify({ id: "srv-1234567890abcd123456", ownerId: "another-workspace", name: "foreign-service" }), { status: 200 });
    }
  }));
  const serviceId = "srv-1234567890abcd123456";
  const response = await request(app, "/service/" + serviceId + "/actions", {
    method: "POST",
    body: JSON.stringify({ action: "restart", confirmation: "CONFIRM RESTART " + serviceId })
  });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, "SERVICE_NOT_IN_CONNECTED_WORKSPACE");
  assert.equal(actionSent, false);
});


test("service events and custom domains are restricted to the connected workspace", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const paths = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === "/v1/services/srv-1234567890abcd123456") {
        return new Response(JSON.stringify({ id: "srv-1234567890abcd123456", ownerId: "tea-test", name: "api", plan: "free" }), { status: 200 });
      }
      if (path.endsWith("/events")) return new Response(JSON.stringify([{ event: { id: "evt-1", type: "deploy_live" } }]), { status: 200 });
      if (path.endsWith("/custom-domains")) return new Response(JSON.stringify([{ customDomain: { id: "dom-1", name: "example.com", token: "never-return" } }]), { status: 200 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const id = "srv-1234567890abcd123456";
  const events = await request(app, "/service/" + id + "/events");
  assert.equal(events.status, 200);
  assert.equal((await events.json()).events[0].type, "deploy_live");
  const domains = await request(app, "/service/" + id + "/domains");
  assert.equal(domains.status, 200);
  const domain = (await domains.json()).domains[0];
  assert.equal(domain.name, "example.com");
  assert.equal("token" in domain, false);
  assert.equal(paths.filter(path => path === "/v1/services/" + id).length, 2);
});


test("Postgres backup inspection never exposes signed export URLs", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/postgres/dpg-1234567890abcd123456") return new Response(JSON.stringify({ id: "dpg-1234567890abcd123456", ownerId: "tea-test" }), { status: 200 });
      if (path.endsWith("/export")) return new Response(JSON.stringify([{ id: "exp-1", createdAt: "2026-12-28T00:00:00Z", url: "https://signed.example/private" }]), { status: 200 });
      if (path.endsWith("/recovery")) return new Response(JSON.stringify({ recoveryStatus: "AVAILABLE", startsAt: "2026-12-27T00:00:00Z" }), { status: 200 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const response = await request(app, "/postgres/dpg-1234567890abcd123456/backups");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.exports[0].downloadAvailable, true);
  assert.equal("url" in body.exports[0], false);
  assert.equal(body.recovery.recoveryStatus, "AVAILABLE");
});

test("disk snapshot inspection exposes metadata but never restore keys", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/disks/dsk-1234567890abcd123456") return new Response(JSON.stringify({ id: "dsk-1234567890abcd123456", ownerId: "tea-test" }), { status: 200 });
      if (path.endsWith("/snapshots")) return new Response(JSON.stringify([{ id: "snap-1", createdAt: "2026-12-28T00:00:00Z", sizeGB: 5, key: "short-lived-restore-key" }]), { status: 200 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const response = await request(app, "/disk/dsk-1234567890abcd123456/snapshots");
  assert.equal(response.status, 200);
  const snapshot = (await response.json()).snapshots[0];
  assert.equal(snapshot.restoreAvailable, true);
  assert.equal("key" in snapshot, false);
  assert.equal("snapshotKey" in snapshot, false);
});


test("owner action audit returns metadata only and is isolated by authenticated owner", async () => {
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT id, workspace_id, resource_type/i.test(sql)) {
        assert.deepEqual(values, ["owner-1"]);
        return { rows: [{ id: "audit-1", workspace_id: "tea-test", resource_type: "service", resource_id: "srv-1234567890abcd123456", action: "deploy", outcome: "accepted", created_at: "2026-12-28T00:00:00Z" }] };
      }
      throw new Error("Unexpected SQL");
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl: async () => { throw new Error("provider must not be called"); }
  }));
  const response = await request(app, "/audit");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.audit[0].action, "deploy");
  assert.equal(body.audit[0].outcome, "accepted");
  assert.equal("apiKey" in body.audit[0], false);
});


test("rollback passes a deactivated deploy for the same service to Render and records audit", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const auditOutcomes = [];
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      if (/INSERT INTO irhcf_n_rendering_power_action_audit/i.test(sql)) { auditOutcomes.push(values[6]); return { rows: [] }; }
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const deployId = "dep-1234567890abcd123456";
  const seen = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      const path = new URL(url).pathname;
      seen.push({ path, method: options.method || "GET", body: options.body });
      if (path === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", name: "api", plan: "free" }), { status: 200 });
      if (path === "/v1/services/" + serviceId + "/deploys/" + deployId) return new Response(JSON.stringify({ id: deployId, serviceId, status: "deactivated" }), { status: 200 });
      if (path === "/v1/services/" + serviceId + "/rollback") return new Response(JSON.stringify({ id: "dep-rollback", status: "build_in_progress" }), { status: 201 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const response = await request(app, "/service/" + serviceId + "/actions", {
    method: "POST",
    body: JSON.stringify({ action: "rollback", deployId, confirmation: "CONFIRM ROLLBACK " + serviceId + " " + deployId })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).action, "rollback");
  assert.deepEqual(seen.map(item => item.path), [
    "/v1/services/" + serviceId,
    "/v1/services/" + serviceId + "/deploys/" + deployId,
    "/v1/services/" + serviceId + "/rollback"
  ]);
  assert.deepEqual(JSON.parse(seen[2].body), { deployId });
  assert.deepEqual(auditOutcomes, ["requested", "accepted"]);
});

test("rollback rejects a failed deploy before any rollback request", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const deployId = "dep-1234567890abcd123456";
  const seen = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      seen.push(path);
      if (path === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", plan: "free" }), { status: 200 });
      return new Response(JSON.stringify({ id: deployId, serviceId, status: "build_failed" }), { status: 200 });
    }
  }));
  const response = await request(app, "/service/" + serviceId + "/actions", {
    method: "POST",
    body: JSON.stringify({ action: "rollback", deployId, confirmation: "CONFIRM ROLLBACK " + serviceId + " " + deployId })
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "DEPLOY_NOT_ROLLBACK_ELIGIBLE");
  assert.equal(seen.length, 2);
});


test("workflow automation history returns safe run summaries without input or result payloads", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const paths = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const parsed = new URL(url);
      paths.push(parsed.pathname);
      if (parsed.pathname === "/v1/tasks") return new Response(JSON.stringify([{ task: { id: "tsk-1", name: "build", input: { SECRET: "private" } } }]), { status: 200 });
      if (parsed.pathname === "/v1/flows") return new Response(JSON.stringify([{ flow: { id: "flw-1", name: "release" } }]), { status: 200 });
      if (parsed.pathname === "/v1/task-runs") return new Response(JSON.stringify([{ taskRun: { id: "trn-1", status: "failed", input: { token: "private" }, results: ["private"], error: "private error", attempts: [{ status: "failed" }] } }]), { status: 200 });
      if (parsed.pathname === "/v1/flow-runs") return new Response(JSON.stringify([{ flowRun: { id: "frn-1", status: "succeeded", results: ["private"] } }]), { status: 200 });
      throw new Error("Unexpected provider path " + parsed.pathname);
    }
  }));
  const response = await request(app, "/automation/runs");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.automation.tasks[0].name, "build");
  assert.equal(body.automation.taskRuns[0].status, "failed");
  assert.equal(body.automation.taskRuns[0].attemptsCount, 1);
  assert.equal("input" in body.automation.taskRuns[0], false);
  assert.equal("results" in body.automation.taskRuns[0], false);
  assert.equal("error" in body.automation.taskRuns[0], false);
  assert.deepEqual(paths.sort(), ["/v1/flows", "/v1/task-runs", "/v1/tasks", "/v1/flow-runs"].sort());
});


test("Blueprint validation uploads YAML to Render without applying infrastructure", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  let requestOptions;
  const app = express();
  app.use(express.json({ limit: "11mb" }));
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.render.com/v1/blueprints/validate");
      requestOptions = options;
      return new Response(JSON.stringify({ valid: true, plan: { services: ["api"], totalActions: 1 } }), { status: 200 });
    }
  }));
  const response = await request(app, "/blueprints/validate", {
    method: "POST", body: JSON.stringify({ yaml: "services:\n  - type: web\n    name: api\n    plan: free\n" })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).validation.valid, true);
  assert.equal(requestOptions.body instanceof FormData, true);
  assert.equal(requestOptions.headers["Content-Type"], undefined);
  assert.equal(requestOptions.body.get("ownerId"), "tea-test");
  assert.match(await requestOptions.body.get("file").text(), /name: api/);
});

test("Blueprint validation rejects empty or oversized YAML before provider calls", async () => {
  const pool = { async query(sql) { if (/CREATE TABLE/i.test(sql)) return { rows: [] }; throw new Error("must not query credentials"); } };
  const app = express();
  app.use(express.json({ limit: "11mb" }));
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl: async () => { throw new Error("must not call Render"); }
  }));
  const empty = await request(app, "/blueprints/validate", { method: "POST", body: JSON.stringify({ yaml: "  " }) });
  assert.equal(empty.status, 400);
  const large = await request(app, "/blueprints/validate", { method: "POST", body: JSON.stringify({ yaml: "x".repeat(8 * 1024 * 1024 + 1) }) });
  assert.equal(large.status, 400);
});


test("custom domain creation requires exact confirmation and workspace ownership", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  process.env.IRHCF_N_RENDERING_POWER_ALLOW_BILLABLE_DOMAIN_CHANGES = "true";
  const audit = [];
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      if (/INSERT INTO irhcf_n_rendering_power_action_audit/i.test(sql)) { audit.push(values[6]); return { rows: [] }; }
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const seen = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      const path = new URL(url).pathname;
      seen.push({ path, method: options.method || "GET", body: options.body });
      if (path === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", name: "api" }), { status: 200 });
      if (path === "/v1/services/" + serviceId + "/custom-domains") return new Response(JSON.stringify({ id: "dom-1", name: "app.example.com", verificationStatus: "pending" }), { status: 201 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const response = await request(app, "/service/" + serviceId + "/domains", {
    method: "POST",
    body: JSON.stringify({ domain: "app.example.com", confirmation: "CONFIRM ADD DOMAIN " + serviceId + " app.example.com" })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).domain, "app.example.com");
  assert.equal(seen[1].method, "POST");
  assert.deepEqual(JSON.parse(seen[1].body), { name: "app.example.com" });
  assert.deepEqual(audit, ["requested", "accepted"]);
});

test("custom domain rejects malformed names and missing confirmation before provider calls", async () => {
  delete process.env.IRHCF_N_RENDERING_POWER_ALLOW_BILLABLE_DOMAIN_CHANGES;
  const pool = { async query(sql) { if (/CREATE TABLE/i.test(sql)) return { rows: [] }; throw new Error("must not read connection"); } };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl: async () => { throw new Error("must not call Render"); }
  }));
  const id = "srv-1234567890abcd123456";
  const invalid = await request(app, "/service/" + id + "/domains", { method: "POST", body: JSON.stringify({ domain: "not a domain" }) });
  assert.equal(invalid.status, 400);
  const noConfirm = await request(app, "/service/" + id + "/domains", { method: "POST", body: JSON.stringify({ domain: "app.example.com" }) });
  assert.equal(noConfirm.status, 428);
});


test("service configuration inspection returns variable names but never secret values or file contents", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/services/srv-1234567890abcd123456") return new Response(JSON.stringify({ id: "srv-1234567890abcd123456", ownerId: "tea-test", name: "api", type: "web_service", status: "running", region: "frankfurt", plan: "free", autoDeploy: true, branch: "main", repo: "https://user:token@git.example.org/org/repo?token=hidden", serviceDetails: { numInstances: 1, autoscaling: { enabled: true, minInstances: 1, maxInstances: 3, targetCPUPercent: 70 }, buildCommand: "echo secret-command" } }), { status: 200 });
      if (path.endsWith("/env-vars")) return new Response(JSON.stringify([{ envVar: { key: "DATABASE_URL", value: "postgres://private-secret" } }, { envVar: { key: "FEATURE_FLAG", value: "on" } }]), { status: 200 });
      if (path.endsWith("/secret-files")) return new Response(JSON.stringify([{ secretFile: { name: "service.json", content: "private-file-content", createdAt: "2026-12-28T00:00:00Z" } }]), { status: 200 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const response = await request(app, "/service/srv-1234567890abcd123456/configuration");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.serviceMetadata.repoHost, "git.example.org");
  assert.equal(body.serviceMetadata.autoscaling.maxInstances, 3);
  assert.equal(body.serviceMetadata.plan, "free");
  assert.equal(body.envVars[0].key, "DATABASE_URL");
  assert.equal(body.envVars[0].valueConfigured, true);
  assert.equal("value" in body.envVars[0], false);
  assert.equal(body.secretFiles[0].name, "service.json");
  assert.equal("content" in body.secretFiles[0], false);
  assert.equal(body.valuesExposed, false);
  assert.equal(JSON.stringify(body).includes("postgres://private-secret"), false);
  assert.equal(JSON.stringify(body).includes("private-file-content"), false);
  assert.equal(JSON.stringify(body).includes("hidden"), false);
  assert.equal(JSON.stringify(body).includes("secret-command"), false);
});


test("environment variable update is typed-confirmed, workspace-scoped and never persisted in audit", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const audit = [];
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      if (/INSERT INTO irhcf_n_rendering_power_action_audit/i.test(sql)) { audit.push(values.slice(3)); return { rows: [] }; }
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const secretValue = "do-not-persist-this-secret";
  const seen = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      const path = new URL(url).pathname;
      seen.push({ path, method: options.method || "GET", body: options.body });
      if (path === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", plan: "free" }), { status: 200 });
      if (path.endsWith("/env-vars/DATABASE_URL")) return new Response(JSON.stringify({ key: "DATABASE_URL" }), { status: 200 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const response = await request(app, "/service/" + serviceId + "/env-vars/DATABASE_URL", {
    method: "PUT",
    body: JSON.stringify({ value: secretValue, confirmation: "CONFIRM UPDATE ENV " + serviceId + " DATABASE_URL" })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.valueExposed, false);
  assert.equal(JSON.stringify(body).includes(secretValue), false);
  assert.equal(JSON.parse(seen[1].body).value, secretValue);
  assert.deepEqual(audit, [
    ["service", serviceId, "env_update:DATABASE_URL", "requested"],
    ["service", serviceId, "env_update:DATABASE_URL", "accepted"]
  ]);
  assert.equal(JSON.stringify(audit).includes(secretValue), false);
});

test("environment variable update rejects invalid keys and missing confirmation", async () => {
  const pool = { async query(sql) { if (/CREATE TABLE/i.test(sql)) return { rows: [] }; throw new Error("must not read connection"); } };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl: async () => { throw new Error("must not call Render"); }
  }));
  const id = "srv-1234567890abcd123456";
  const invalid = await request(app, "/service/" + id + "/env-vars/BAD%20KEY", {
    method: "PUT", body: JSON.stringify({ value: "x", confirmation: "CONFIRM UPDATE ENV " + id + " BAD KEY" })
  });
  assert.equal(invalid.status, 400);
  const noConfirm = await request(app, "/service/" + id + "/env-vars/KEY", {
    method: "PUT", body: JSON.stringify({ value: "x" })
  });
  assert.equal(noConfirm.status, 428);
});


test("service routing inventory redacts sensitive header values", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/services/srv-1234567890abcd123456") return new Response(JSON.stringify({ id: "srv-1234567890abcd123456", ownerId: "tea-test" }), { status: 200 });
      if (path.endsWith("/headers")) return new Response(JSON.stringify([
        { header: { id: "hdr-1", name: "Authorization", value: "Bearer private-token", path: "/*" } },
        { header: { id: "hdr-2", name: "X-Frame-Options", value: "DENY", path: "/*" } }
      ]), { status: 200 });
      if (path.endsWith("/routes")) return new Response(JSON.stringify([{ route: { id: "rte-1", type: "redirect", source: "/old", destination: "/new", priority: 0 } }]), { status: 200 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const response = await request(app, "/service/srv-1234567890abcd123456/routing");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.headers[0].value, "[REDACTED]");
  assert.equal(body.headers[1].value, "DENY");
  assert.equal(body.routes[0].destination, "/new");
  assert.equal(JSON.stringify(body).includes("private-token"), false);
});


test("deploy history refuses a service outside the connected workspace", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  let deployListCalled = false;
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/services/srv-1234567890abcd123456") return new Response(JSON.stringify({ id: "srv-1234567890abcd123456", ownerId: "other-workspace" }), { status: 200 });
      if (path.endsWith("/deploys")) deployListCalled = true;
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const response = await request(app, "/service/srv-1234567890abcd123456/deploys");
  assert.equal(response.status, 404);
  assert.equal(deployListCalled, false);
});

test("observability refuses a resource outside the connected workspace", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  let metricsCalled = false;
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/services/srv-1234567890abcd123456") return new Response(JSON.stringify({ id: "srv-1234567890abcd123456", ownerId: "other-workspace" }), { status: 200 });
      if (path.startsWith("/v1/metrics/") || path === "/v1/logs") metricsCalled = true;
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const response = await request(app, "/observability?resourceId=srv-1234567890abcd123456");
  assert.equal(response.status, 404);
  assert.equal(metricsCalled, false);
});

test("rollback refuses a deploy with no verified service ownership", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const deployId = "dep-1234567890abcd123456";
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", plan: "free" }), { status: 200 });
      if (path.endsWith("/deploys/" + deployId)) return new Response(JSON.stringify({ id: deployId, status: "deactivated" }), { status: 200 });
      throw new Error("Rollback must not be called");
    }
  }));
  const response = await request(app, "/service/" + serviceId + "/actions", {
    method: "POST",
    body: JSON.stringify({ action: "rollback", deployId, confirmation: "CONFIRM ROLLBACK " + serviceId + " " + deployId })
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "DEPLOY_SERVICE_MISMATCH");
});


test("Render workspace audit log is read-only and redacts actor identity and secret metadata", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  let requestedPath = "";
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      requestedPath = new URL(url).pathname + new URL(url).search;
      return new Response(JSON.stringify([{ cursor: "next", auditLog: {
        id: "aud-123456789", timestamp: "2026-12-28T00:00:00Z", event: "UpdateServiceEvent", status: "success",
        actor: { type: "user", id: "usr-123456789", email: "private@example.com" },
        metadata: { service: "srv-1234567890abcd123456", apiKey: "private", field: "env_vars", value: "private-value" }
      } }]), { status: 200 });
    }
  }));
  const response = await request(app, "/render-audit");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.logs[0].event, "UpdateServiceEvent");
  assert.deepEqual(body.logs[0].actor, { type: "user", id: "usr-123456789" });
  assert.equal("apiKey" in body.logs[0].metadata, false);
  assert.equal("value" in body.logs[0].metadata, false);
  assert.equal(JSON.stringify(body).includes("private@example.com"), false);
  assert.equal(requestedPath, "/v1/owners/tea-test/audit-logs?limit=100&direction=backward");
});


test("workspace verification lists accessible workspaces without persisting the API key", async () => {
  const { app, rows } = makeHarness({
    fetchImpl: async url => {
      assert.equal(url, "https://api.render.com/v1/owners?limit=100");
      return new Response(JSON.stringify([
        { owner: { id: "tea-one", name: "Personal" } },
        { owner: { id: "tea-two", name: "Company" } }
      ]), { status: 200 });
    }
  });
  const response = await request(app, "/workspaces", {
    method: "POST", body: JSON.stringify({ apiKey: "render_test_api_key_1234567890" })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.workspaces, [
    { id: "tea-one", name: "Personal" },
    { id: "tea-two", name: "Company" }
  ]);
  assert.equal(rows.size, 0);
});


test("connection saves only the explicitly selected workspace returned by Render", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const { app, rows } = makeHarness({
    fetchImpl: async () => new Response(JSON.stringify([
      { owner: { id: "tea-one", name: "Personal" } },
      { owner: { id: "tea-two", name: "Company" } }
    ]), { status: 200 })
  });
  const response = await request(app, "/connect", {
    method: "POST", body: JSON.stringify({ apiKey: "render_test_api_key_1234567890", workspaceId: "tea-two" })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).workspace.id, "tea-two");
  assert.equal(rows.get("owner-1").workspace_id, "tea-two");
});

test("connection refuses a workspace not returned by the supplied API key", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const { app, rows } = makeHarness({
    fetchImpl: async () => new Response(JSON.stringify([{ owner: { id: "tea-one", name: "Personal" } }]), { status: 200 })
  });
  const response = await request(app, "/connect", {
    method: "POST", body: JSON.stringify({ apiKey: "render_test_api_key_1234567890", workspaceId: "tea-attacker" })
  });
  assert.equal(response.status, 403);
  assert.equal(rows.size, 0);
});


test("custom-domain DNS verification requires exact confirmation and workspace ownership", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const auditOutcomes = [];
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      if (/INSERT INTO irhcf_n_rendering_power_action_audit/i.test(sql)) { auditOutcomes.push(values[6]); return { rows: [] }; }
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test" }), { status: 200 });
      if (path.endsWith("/verify") && options.method === "POST") return new Response("", { status: 202 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const domain = "app.example.com";
  const response = await request(app, "/service/" + serviceId + "/domains/" + domain + "/verify", {
    method: "POST", body: JSON.stringify({ confirmation: "CONFIRM VERIFY DOMAIN " + serviceId + " " + domain })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
  assert.deepEqual(auditOutcomes, ["requested", "accepted"]);
});

test("custom-domain DNS verification rejects a missing confirmation phrase", async () => {
  const { app } = makeHarness({ fetchImpl: async () => { throw new Error("must not call Render"); } });
  const serviceId = "srv-1234567890abcd123456";
  const response = await request(app, "/service/" + serviceId + "/domains/app.example.com/verify", {
    method: "POST", body: JSON.stringify({ confirmation: "wrong" })
  });
  assert.equal(response.status, 428);
});


test("environment group inspection exposes names and links but never secret values or file contents", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const envGroupId = "evg-1234567890abcd123456";
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      assert.equal(new URL(url).pathname, "/v1/env-groups/" + envGroupId);
      return new Response(JSON.stringify({ envGroup: {
        id: envGroupId, ownerId: "tea-test", name: "production",
        envVars: [{ key: "DATABASE_URL", value: "postgres://private" }, { key: "PUBLIC_FLAG", value: "true" }],
        secretFiles: [{ name: "service-account.json", content: "{private}" }],
        serviceLinks: [{ id: "srv-1234567890abcd123456", name: "api", type: "web" }]
      } }), { status: 200 });
    }
  }));
  const response = await request(app, "/env-group/" + envGroupId + "/configuration");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.envVars.map(item => item.key), ["DATABASE_URL", "PUBLIC_FLAG"]);
  assert.equal(body.envVars[0].valueConfigured, true);
  assert.equal(body.secretFiles[0].name, "service-account.json");
  assert.equal(body.envGroup.serviceLinks[0].id, "srv-1234567890abcd123456");
  assert.equal(JSON.stringify(body).includes("postgres://private"), false);
  assert.equal(JSON.stringify(body).includes("{private}"), false);
});


test("environment group variable update requires confirmation and never records its value", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const auditRows = [];
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      if (/INSERT INTO irhcf_n_rendering_power_action_audit/i.test(sql)) { auditRows.push(values); return { rows: [] }; }
      throw new Error("Unexpected SQL");
    }
  };
  const envGroupId = "evg-1234567890abcd123456";
  let updateBody;
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/v1/env-groups/" + envGroupId) {
        return new Response(JSON.stringify({ id: envGroupId, ownerId: "tea-test", name: "production" }), { status: 200 });
      }
      if (parsed.pathname === "/v1/env-groups/" + envGroupId + "/env-vars/DATABASE_URL" && options.method === "PUT") {
        updateBody = JSON.parse(options.body);
        return new Response(JSON.stringify({ id: envGroupId, ownerId: "tea-test" }), { status: 200 });
      }
      throw new Error("Unexpected provider path " + parsed.pathname);
    }
  }));
  const response = await request(app, "/env-group/" + envGroupId + "/env-vars/DATABASE_URL", {
    method: "PUT",
    body: JSON.stringify({ value: "postgres://private", confirmation: "CONFIRM UPDATE ENV GROUP " + envGroupId + " DATABASE_URL" })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.valueExposed, false);
  assert.equal(updateBody.value, "postgres://private");
  assert.equal(JSON.stringify(auditRows).includes("postgres://private"), false);
  assert.deepEqual(auditRows.map(row => [row[3], row[5], row[6]]), [
    ["environment_group", "env_group_update:DATABASE_URL", "requested"],
    ["environment_group", "env_group_update:DATABASE_URL", "accepted"]
  ]);
});


test("custom-domain creation is blocked by default under the zero-budget policy", async () => {
  delete process.env.IRHCF_N_RENDERING_POWER_ALLOW_BILLABLE_DOMAIN_CHANGES;
  let providerCalled = false;
  const { app } = makeHarness({ fetchImpl: async () => { providerCalled = true; throw new Error("must not call Render"); } });
  const serviceId = "srv-1234567890abcd123456";
  const response = await request(app, "/service/" + serviceId + "/domains", {
    method: "POST",
    body: JSON.stringify({ domain: "example.org", confirmation: "CONFIRM ADD DOMAIN " + serviceId + " example.org" })
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "BILLABLE_DOMAIN_ACTION_DISABLED");
  assert.equal(providerCalled, false);
});


test("status reports custom-domain creation disabled by default under zero-budget policy", async () => {
  delete process.env.IRHCF_N_RENDERING_POWER_ALLOW_BILLABLE_DOMAIN_CHANGES;
  const { app } = makeHarness({ fetchImpl: async () => { throw new Error("Render must not be called"); } });
  const response = await request(app, "/status");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.billableDomainChangesEnabled, false);
  assert.equal(body.paidOperationsEnabled, false);
});


test("Postgres diagnostics expose performance metadata but omit SQL text and client addresses", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const postgresId = "dpg-1234567890abcd123456";
  const paths = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === "/v1/postgres/" + postgresId) return new Response(JSON.stringify({ id: postgresId, ownerId: "tea-test" }), { status: 200 });
      if (path.endsWith("/query/processes")) return new Response(JSON.stringify({ processes: [{ pid: 12, state: "active", query: "SELECT * FROM private_table", clientAddr: "203.0.113.7", duration: 3.5 }] }), { status: 200 });
      if (path.endsWith("/query/top-queries")) return new Response(JSON.stringify({ topQueries: [{ queryId: "q1", calls: 7, totalTimeMs: 100, query: "SELECT secret FROM users" }] }), { status: 200 });
      if (path.endsWith("/query/sizes")) return new Response(JSON.stringify({ sizes: [{ Database: "app", Bytes: 4096 }] }), { status: 200 });
      if (path.endsWith("/query/table-scans")) return new Response(JSON.stringify({ tableScans: [{ Table: "orders", Scans: 9 }] }), { status: 200 });
      throw new Error("Unexpected path " + path);
    }
  }));
  const response = await request(app, "/postgres/" + postgresId + "/diagnostics");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.diagnostics.processes[0].duration, 3.5);
  assert.equal("query" in body.diagnostics.processes[0], false);
  assert.equal("clientAddr" in body.diagnostics.processes[0], false);
  assert.equal("query" in body.diagnostics.topQueries[0], false);
  assert.equal(body.diagnostics.sizes[0].Bytes, 4096);
  assert.equal(body.diagnostics.tableScans[0].Scans, 9);
  assert.equal(body.sqlTextExposed, false);
  assert.equal(body.clientAddressesExposed, false);
  assert.equal(paths.length, 5);
});

test("Postgres diagnostics rejects resources outside the connected workspace", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  let diagnosticCalled = false;
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/postgres/dpg-1234567890abcd123456") return new Response(JSON.stringify({ id: "dpg-1234567890abcd123456", ownerId: "other-workspace" }), { status: 200 });
      if (path.includes("/query/")) diagnosticCalled = true;
      throw new Error("Unexpected path " + path);
    }
  }));
  const response = await request(app, "/postgres/dpg-1234567890abcd123456/diagnostics");
  assert.equal(response.status, 404);
  assert.equal(diagnosticCalled, false);
});


test("service runtime details show instances, outbound IPs and safe one-off job summaries", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test" }), { status: 200 });
      if (path.endsWith("/instances")) return new Response(JSON.stringify([{ id: "ins-1", status: "running", region: "frankfurt" }]), { status: 200 });
      if (path.endsWith("/outbound-ips")) return new Response(JSON.stringify({ ips: ["192.0.2.1"] }), { status: 200 });
      if (path.endsWith("/jobs")) return new Response(JSON.stringify([{ job: { id: "job-12345678901234567890", status: "succeeded", startCommand: "echo private", createdAt: "2026-12-28T00:00:00Z" } }]), { status: 200 });
      throw new Error("Unexpected path " + path);
    }
  }));
  const response = await request(app, "/service/" + serviceId + "/runtime-details");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.runtime.instances[0].status, "running");
  assert.deepEqual(body.runtime.outboundIPs, ["192.0.2.1"]);
  assert.equal(body.runtime.jobs[0].status, "succeeded");
  assert.equal("startCommand" in body.runtime.jobs[0], false);
});

test("build source history verifies workspace ownership and summarizes nested build runs", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const buildSourceId = "bsc-1234567890";
  const paths = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === "/v1/build-sources/" + buildSourceId) return new Response(JSON.stringify({ id: buildSourceId, ownerId: "tea-test" }), { status: 200 });
      if (path.endsWith("/builds")) return new Response(JSON.stringify([{ build: { id: "bld-1234567890", createdAt: "2026-12-28T00:00:00Z", buildRun: { status: "succeeded", commitId: "abc123", buildStartedAt: "2026-12-28T00:01:00Z" }, image: { imageUrl: "https://registry.example/private" } } }]), { status: 200 });
      throw new Error("Unexpected path " + path);
    }
  }));
  const response = await request(app, "/build-source/" + buildSourceId + "/builds");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.builds[0].status, "succeeded");
  assert.equal(body.builds[0].commitId, "abc123");
  assert.equal(paths.length, 2);
});


test("build source configuration shows names and metadata without env values or secret file contents", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const buildSourceId = "bsc-1234567890";
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      assert.equal(new URL(url).pathname, "/v1/build-sources/" + buildSourceId);
      return new Response(JSON.stringify({
        id: buildSourceId, name: "shared", ownerId: "tea-test", projectId: "prj-1",
        git: { runtime: "node", branch: "main", repoUrl: "https://private-user:private-token@git.example.org/org/repo?access_token=hidden", buildCommand: "npm run build" },
        envVars: [{ key: "API_SECRET", value: "do-not-return" }, { key: "MODE", value: "production" }],
        secretFiles: [{ name: "private.pem", content: "private-content" }],
        envGroupIds: ["evg-1234567890"], serviceLinks: [{ id: "srv-1234567890abcd123456", name: "api" }]
      }), { status: 200 });
    }
  }));
  const response = await request(app, "/build-source/" + buildSourceId + "/configuration");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.buildSource.repoHost, "git.example.org");
  assert.equal(body.buildSource.runtime, "node");
  assert.equal(body.buildSource.envVars[0].valueConfigured, true);
  assert.equal(body.buildSource.secretFiles[0].name, "private.pem");
  assert.deepEqual(body.buildSource.linkedServiceIds, ["srv-1234567890abcd123456"]);
  assert.equal(JSON.stringify(body).includes("do-not-return"), false);
  assert.equal(JSON.stringify(body).includes("private-token"), false);
  assert.equal(JSON.stringify(body).includes("private-content"), false);
});


test("webhook delivery history exposes event status but omits response bodies and errors", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const webhookId = "whk-12345678901234567890";
  const paths = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const parsed = new URL(url);
      paths.push(parsed.pathname);
      if (parsed.pathname === "/v1/webhooks") return new Response(JSON.stringify([{ webhook: { id: webhookId, name: "deploy", secret: "private" } }]), { status: 200 });
      if (parsed.pathname === "/v1/webhooks/" + webhookId + "/events") return new Response(JSON.stringify([{ webhookEvent: { id: "whe-1", eventId: "evt-1", eventType: "deploy_ended", sentAt: "2026-12-28T00:00:00Z", statusCode: 500, responseBody: "private response", error: "private failure" } }]), { status: 200 });
      throw new Error("Unexpected path " + parsed.pathname);
    }
  }));
  const response = await request(app, "/webhook/" + webhookId + "/events");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.events[0].statusCode, 500);
  assert.equal("responseBody" in body.events[0], false);
  assert.equal("error" in body.events[0], false);
  assert.equal(body.responseBodiesExposed, false);
  assert.deepEqual(paths, ["/v1/webhooks", "/v1/webhooks/" + webhookId + "/events"]);
});


test("observability log output redacts embedded API tokens, passwords, URLs and commands", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.pathname === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test" }), { status: 200 });
      if (parsed.pathname.startsWith("/v1/metrics/")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (parsed.pathname === "/v1/logs") return new Response(JSON.stringify([{
        message: "API_KEY=secretvalue Bearer supersecret DATABASE_URL=postgres://dbuser:dbpass@db.example/app",
        url: "https://user:pass@example.org/log?token=hidden-token",
        command: "echo hidden-command"
      }]), { status: 200 });
      throw new Error("Unexpected provider path " + parsed.pathname);
    }
  }));
  const response = await request(app, "/observability?resourceId=" + serviceId);
  assert.equal(response.status, 200);
  const body = await response.json();
  const output = JSON.stringify(body.logs);
  for (const secret of ["secretvalue", "supersecret", "dbuser", "dbpass", "user:pass", "hidden-token", "hidden-command", "example.org/log"]) {
    assert.equal(output.includes(secret), false, "log output must redact " + secret);
  }
  assert.match(output, /REDACTED/);
});


test("observability stream settings omit tokens and endpoint paths", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/metrics-stream/tea-test") return new Response(JSON.stringify({ provider: "DATADOG", url: "https://metrics.example.org/private/path", token: "private-metrics-token" }), { status: 200 });
      if (path === "/v1/logs/streams/owner/tea-test") return new Response(JSON.stringify({ setting: "enabled", endpoint: "https://logs.example.org/private/path", token: "private-logs-token" }), { status: 200 });
      if (path === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test" }), { status: 200 });
      if (path === "/v1/logs/streams/resource/" + serviceId) return new Response(JSON.stringify({ setting: "enabled", endpoint: "https://service-logs.example.org/private/path", token: "private-service-token" }), { status: 200 });
      throw new Error("Unexpected path " + path);
    }
  }));
  const response = await request(app, "/observability/streams?resourceId=" + serviceId);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.streams.metrics.url, "https://metrics.example.org");
  assert.equal(body.streams.workspaceLogs.endpoint, "https://logs.example.org");
  assert.equal(body.streams.serviceLogs.endpoint, "https://service-logs.example.org");
  assert.equal(JSON.stringify(body).includes("private-metrics-token"), false);
  assert.equal(JSON.stringify(body).includes("private-logs-token"), false);
  assert.equal(JSON.stringify(body).includes("/private/path"), false);
});


test("workspace and service notification settings require exact confirmation and audit accepted changes", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const audit = [];
  const pool = {
    async query(sql, values = []) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      if (/INSERT INTO irhcf_n_rendering_power_action_audit/i.test(sql)) { audit.push(values); return { rows: [] }; }
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const requests = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      const parsed = new URL(url);
      requests.push({ path: parsed.pathname, method: options.method || "GET", body: options.body });
      if (parsed.pathname === "/v1/notification-settings/owners/tea-test") return new Response(JSON.stringify({ ownerId: "tea-test", emailEnabled: false, notificationsToSend: "failure" }), { status: 200 });
      if (parsed.pathname === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test" }), { status: 200 });
      if (parsed.pathname === "/v1/notification-settings/overrides/services/" + serviceId) return new Response(JSON.stringify({ serviceId, notificationsToSend: "none" }), { status: 200 });
      throw new Error("Unexpected path " + parsed.pathname);
    }
  }));
  const workspace = await request(app, "/notifications/workspace", {
    method: "POST", body: JSON.stringify({ emailEnabled: false, notificationsToSend: "failure", confirmation: "CONFIRM WORKSPACE NOTIFICATIONS tea-test" })
  });
  assert.equal(workspace.status, 200);
  const service = await request(app, "/notifications/service/" + serviceId, {
    method: "POST", body: JSON.stringify({ notificationsToSend: "none", confirmation: "CONFIRM SERVICE NOTIFICATIONS " + serviceId })
  });
  assert.equal(service.status, 200);
  assert.deepEqual(requests.map(x => x.method), ["PATCH", "GET", "PATCH"]);
  assert.deepEqual(JSON.parse(requests[0].body), { emailEnabled: false, notificationsToSend: "failure" });
  assert.deepEqual(JSON.parse(requests[2].body), { notificationsToSend: "none" });
  assert.equal(audit.length, 2);
});

test("notification setting updates reject missing typed confirmation before provider mutation", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  let providerCalled = false;
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async () => { providerCalled = true; throw new Error("must not mutate Render"); }
  }));
  const response = await request(app, "/notifications/workspace", {
    method: "POST", body: JSON.stringify({ emailEnabled: true })
  });
  assert.equal(response.status, 428);
  assert.equal(providerCalled, false);
});


test("deploy and resume are blocked for paid or unknown plans under zero-budget policy", async () => {
  delete process.env.IRHCF_N_RENDERING_POWER_ALLOW_PAID_OPERATIONS;
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const seen = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      seen.push({ path: new URL(url).pathname, method: options.method || "GET" });
      return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", plan: "starter", name: "paid-service" }), { status: 200 });
    }
  }));
  const response = await request(app, "/service/" + serviceId + "/actions", {
    method: "POST", body: JSON.stringify({ action: "deploy", confirmation: "CONFIRM DEPLOY " + serviceId })
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "PAID_OPERATION_DISABLED");
  assert.deepEqual(seen, [{ path: "/v1/services/" + serviceId, method: "GET" }]);
});


test("sandbox group resources expose build, snapshot and credential metadata without execution or secrets", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const groupId = "sbg-12345678901234567890";
  const paths = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const parsed = new URL(url);
      paths.push(parsed.pathname);
      if (parsed.pathname === "/v1/sandbox-groups/" + groupId) return new Response(JSON.stringify({ id: groupId, ownerId: "tea-test", name: "agents" }), { status: 200 });
      if (parsed.pathname.endsWith("/builds")) return new Response(JSON.stringify([{ sandboxBuild: { id: "sbb-12345678901234567890", name: "agent-image", status: "succeeded", dockerfile: "private" } }]), { status: 200 });
      if (parsed.pathname.endsWith("/snapshots")) return new Response(JSON.stringify([{ sandboxSnapshot: { id: "snp-12345678901234567890", name: "checkpoint", status: "available", snapshotUrl: "private" } }]), { status: 200 });
      if (parsed.pathname.endsWith("/credentials")) return new Response(JSON.stringify([{ credential: { id: "cred-1", name: "github", secretValue: "private-secret" } }]), { status: 200 });
      throw new Error("Unexpected path " + parsed.pathname);
    }
  }));
  const response = await request(app, "/sandbox-group/" + groupId + "/resources");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.resources.builds[0].status, "succeeded");
  assert.equal(body.resources.snapshots[0].status, "available");
  assert.equal(body.resources.credentials[0].name, "github");
  assert.equal(JSON.stringify(body).includes("private-secret"), false);
  assert.equal(JSON.stringify(body).includes("private"), false);
  assert.equal(body.sandboxExecutionTriggered, false);
  assert.equal(paths.length, 4);
});

test("sandbox group resource inspection rejects groups outside the connected workspace", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  let childrenCalled = false;
  const groupId = "sbg-12345678901234567890";
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async url => {
      const path = new URL(url).pathname;
      if (path === "/v1/sandbox-groups/" + groupId) return new Response(JSON.stringify({ id: groupId, ownerId: "other-workspace" }), { status: 200 });
      childrenCalled = true;
      throw new Error("Child resource lookup must not run");
    }
  }));
  const response = await request(app, "/sandbox-group/" + groupId + "/resources");
  assert.equal(response.status, 404);
  assert.equal(childrenCalled, false);
});


test("header and redirect/rewrite rule creation require exact confirmation and hide header values", async () => {
  process.env.IRHCF_CREDENTIALS_KEY = "test-only-encryption-key";
  const pool = {
    async query(sql) {
      if (/CREATE TABLE/i.test(sql)) return { rows: [] };
      if (/SELECT encrypted_credentials/i.test(sql)) return { rows: [{ encrypted_credentials: encryptJson({ apiKey: "render_test_api_key_1234567890" }), workspace_id: "tea-test", workspace_name: "Test Workspace" }] };
      throw new Error("Unexpected SQL");
    }
  };
  const serviceId = "srv-1234567890abcd123456";
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1",
    fetchImpl: async (url, options = {}) => {
      const path = new URL(url).pathname;
      calls.push({ path, method: options.method || "GET", body: options.body });
      if (path === "/v1/services/" + serviceId) return new Response(JSON.stringify({ id: serviceId, ownerId: "tea-test", plan: "free" }), { status: 200 });
      if (path.endsWith("/headers")) return new Response(JSON.stringify({ id: "hdr-1", path: "/static/*", name: "Cache-Control", value: "private-value" }), { status: 201 });
      if (path.endsWith("/routes")) return new Response(JSON.stringify({ id: "rte-1", type: "redirect", source: "/old", destination: "/new", priority: 1 }), { status: 201 });
      throw new Error("Unexpected provider path " + path);
    }
  }));
  const header = await request(app, "/service/" + serviceId + "/headers", {
    method: "POST", body: JSON.stringify({ path: "/static/*", name: "Cache-Control", value: "private-value", confirmation: "CONFIRM ADD HEADER " + serviceId + " /static/* Cache-Control" })
  });
  assert.equal(header.status, 201);
  const headerBody = await header.json();
  assert.equal(headerBody.header.name, "Cache-Control");
  assert.equal("value" in headerBody.header, false);
  const route = await request(app, "/service/" + serviceId + "/routes", {
    method: "POST", body: JSON.stringify({ type: "redirect", source: "/old", destination: "/new", priority: 1, confirmation: "CONFIRM ADD ROUTE " + serviceId + " redirect /old /new" })
  });
  assert.equal(route.status, 201);
  assert.equal((await route.json()).route.destination, "/new");
  assert.deepEqual(calls.map(x => x.method), ["GET", "POST", "GET", "POST"]);
  assert.deepEqual(JSON.parse(calls[1].body), { path: "/static/*", name: "Cache-Control", value: "private-value" });
  assert.deepEqual(JSON.parse(calls[3].body), { type: "redirect", source: "/old", destination: "/new", priority: 1 });
});

test("header and route rule validation rejects unsafe paths and external redirect targets before provider calls", async () => {
  const pool = { async query(sql) { if (/CREATE TABLE/i.test(sql)) return { rows: [] }; throw new Error("No credentials should be read"); } };
  let providerCalled = false;
  const app = express();
  app.use(express.json());
  app.use("/api/n-rendering-power", createNRenderingPowerRouter({
    pool, authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerUserId: "owner-1", ownerDbUserId: "owner-1", fetchImpl: async () => { providerCalled = true; throw new Error("must not call Render"); }
  }));
  const serviceId = "srv-1234567890abcd123456";
  const header = await request(app, "/service/" + serviceId + "/headers", {
    method: "POST", body: JSON.stringify({ path: "//evil.example", name: "X-Test", value: "x", confirmation: "CONFIRM ADD HEADER " + serviceId + " //evil.example X-Test" })
  });
  assert.equal(header.status, 400);
  const encodedTraversal = await request(app, "/service/" + serviceId + "/routes", {
    method: "POST", body: JSON.stringify({ type: "rewrite", source: "/old/%2e%2e/private", destination: "/safe", confirmation: "CONFIRM ADD ROUTE " + serviceId + " rewrite /old/%2e%2e/private /safe" })
  });
  assert.equal(encodedTraversal.status, 400);
  const headerInjection = await request(app, "/service/" + serviceId + "/headers", {
    method: "POST", body: JSON.stringify({ path: "/safe", name: "X-Test", value: "safe" + String.fromCharCode(13, 10) + "Injected: true", confirmation: "CONFIRM ADD HEADER " + serviceId + " /safe X-Test" })
  });
  const headerInjectionBody = await headerInjection.json();
  assert.equal(headerInjection.status, 400, JSON.stringify(headerInjectionBody));
  const route = await request(app, "/service/" + serviceId + "/routes", {
    method: "POST", body: JSON.stringify({ type: "redirect", source: "/old", destination: "https://evil.example", confirmation: "CONFIRM ADD ROUTE " + serviceId + " redirect /old https://evil.example" })
  });
  assert.equal(route.status, 400);
  assert.equal(providerCalled, false);
});
