"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createNativeNRenderingPowerRouter } = require("./n-rendering-power-native");

async function call(app, path, options = {}) {
  const server = app.listen(0);
  try {
    const response = await fetch("http://127.0.0.1:" + server.address().port + path, { ...options, headers: { "content-type": "application/json", ...(options.headers || {}) } });
    return { status: response.status, body: await response.json() };
  } finally { await new Promise(resolve => server.close(resolve)); }
}

function makeApp(userId = "owner-1", ownerDbUserId = "owner-1", store = null) {
  const app = express(); app.use(express.json());
  app.use("/api/n-rendering-power/native", createNativeNRenderingPowerRouter({ authenticateToken: (req, res, next) => { req.user = { id: userId }; next(); }, ownerDbUserId, store }));
  return app;
}

test("native capability endpoint is owner-only and reports honest capability states", async () => {
  const denied = await call(makeApp("intruder"), "/api/n-rendering-power/native/capabilities");
  assert.equal(denied.status, 403);
  const allowed = await call(makeApp(), "/api/n-rendering-power/native/capabilities");
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.providerIndependent, true);
  assert.equal(allowed.body.mode, "native-control-plane-foundation");
  assert.ok(allowed.body.counts.planned > 0);
});

test("native service validation is non-provisioning and rejects malformed specs", async () => {
  const app = makeApp();
  const good = await call(app, "/api/n-rendering-power/native/services/validate", { method: "POST", body: JSON.stringify({ spec: { name: "irhcf-api", type: "web", runtime: "node", autoDeploy: false } }) });
  assert.equal(good.status, 200); assert.equal(good.body.executable, false); assert.equal(good.body.provisioningStarted, false);
  const bad = await call(app, "/api/n-rendering-power/native/services/validate", { method: "POST", body: JSON.stringify({ spec: { name: "bad name", type: "unknown", runtime: "node" } }) });
  assert.equal(bad.status, 400); assert.ok(bad.body.errors.length >= 2);
});

test("native cost check blocks billable and unknown operations", async () => {
  const app = makeApp();
  const billable = await call(app, "/api/n-rendering-power/native/cost-policy/check", { method: "POST", body: JSON.stringify({ costClass: "billable" }) });
  assert.equal(billable.status, 403);
  const unknown = await call(app, "/api/n-rendering-power/native/cost-policy/check", { method: "POST", body: JSON.stringify({ costClass: "mystery" }) });
  assert.equal(unknown.status, 403);
  const local = await call(app, "/api/n-rendering-power/native/cost-policy/check", { method: "POST", body: JSON.stringify({ costClass: "zero-cost-local" }) });
  assert.equal(local.status, 200);
});

test("native resource APIs persist owner-scoped project, environment and service specifications without provisioning", async () => {
  const calls = [];
  const store = {
    createProject: async (userId, input) => { calls.push(["project", userId, input]); return { id: "p-1", ...input }; },
    listProjects: async userId => [{ id: "p-1", owner: userId }],
    createEnvironment: async (userId, projectId, input) => ({ id: "e-1", projectId, name: input.name }),
    listEnvironments: async (userId, projectId) => [{ id: "e-1", projectId, owner: userId }],
    createService: async (userId, environmentId, spec) => ({ id: "s-1", environmentId, spec, lifecycle_state: "spec_saved" }),
    listServices: async (userId, environmentId) => [{ id: "s-1", environmentId, owner: userId }]
  };
  const app = makeApp("7", "7", store);
  const project = await call(app, "/api/n-rendering-power/native/projects", { method: "POST", body: JSON.stringify({ slug: "irhcf", name: "IRHCF" }) });
  assert.equal(project.status, 201);
  assert.equal(calls[0][1], "7");
  const environments = await call(app, "/api/n-rendering-power/native/projects/p-1/environments", { method: "POST", body: JSON.stringify({ name: "production" }) });
  assert.equal(environments.status, 201);
  const service = await call(app, "/api/n-rendering-power/native/environments/e-1/services", { method: "POST", body: JSON.stringify({ spec: { name: "api", type: "web", runtime: "node" } }) });
  assert.equal(service.status, 201);
  assert.equal(service.body.executable, false);
  assert.equal(service.body.provisioningStarted, false);
  assert.equal(service.body.service.lifecycle_state, "spec_saved");
  const listed = await call(app, "/api/n-rendering-power/native/projects");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.projects[0].owner, "7");
});
