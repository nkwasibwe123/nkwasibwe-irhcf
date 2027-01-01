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

function makeApp(userId = "owner-1", ownerDbUserId = "owner-1", store = null, releaseMonitor = null) {
  const app = express(); app.use(express.json());
  app.use("/api/n-rendering-power/native", createNativeNRenderingPowerRouter({ authenticateToken: (req, res, next) => { req.user = { id: userId }; next(); }, ownerDbUserId, store, releaseMonitor }));
  return app;
}

test("native capability endpoint is owner-only and reports honest capability states", async () => {
  const denied = await call(makeApp("intruder"), "/api/n-rendering-power/native/capabilities");
  assert.equal(denied.status, 403);
  const allowed = await call(makeApp(), "/api/n-rendering-power/native/capabilities");
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.providerIndependent, true);
  assert.equal(typeof allowed.body.secretVaultKeyPresent, "boolean");
  assert.equal(allowed.body.mode, "native-control-plane-foundation");
  assert.ok(allowed.body.counts.planned > 0);
});

test("native inventory aggregates only the authenticated owner's projects, environments and services", async () => {
  const seen = [];
  const store = {
    async listProjects(ownerId) {
      seen.push(["projects", ownerId]);
      return [{ id: "project-1", slug: "one" }, { id: "project-2", slug: "two" }];
    },
    async listEnvironments(ownerId, projectId) {
      seen.push(["environments", ownerId, projectId]);
      return projectId === "project-1" ? [{ id: "env-1", name: "production" }] : [];
    },
    async listServices(ownerId, environmentId) {
      seen.push(["services", ownerId, environmentId]);
      return [{ id: "service-1", name: "api" }, { id: "service-2", name: "worker" }];
    }
  };
  const response = await call(makeApp("owner-7", "owner-7", store), "/api/n-rendering-power/native/inventory");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.counts, { projects: 2, environments: 1, services: 2 });
  assert.equal(response.body.inventory[0].environments[0].services.length, 2);
  assert.deepEqual(response.body.inventory[1].environments, []);
  assert.equal(response.body.executionStarted, false);
  assert.equal(response.body.provisioningStarted, false);
  assert.ok(seen.every(call => call[1] === "owner-7"), "every store query must use the authenticated owner identity");
});

test("native release monitor endpoint is owner-only and never enables release execution", async () => {
  const monitor = { getRuntimeState: () => ({ active: true, lastResult: { queueCount: 2, executionEnabled: false, releaseExecutionEnabled: false } }) };
  const denied = await call(makeApp("intruder", "owner-1", null, monitor), "/api/n-rendering-power/native/releases/monitor");
  assert.equal(denied.status, 403);
  const allowed = await call(makeApp("owner-1", "owner-1", null, monitor), "/api/n-rendering-power/native/releases/monitor");
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.queue.count, 2);
  assert.equal(allowed.body.executionEnabled, false);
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
    listServices: async (userId, environmentId) => [{ id: "s-1", environmentId, owner: userId }],
    putServiceSecret: async (userId, serviceId, name, value) => ({ name, updated_at: "2027-01-01T00:00:00.000Z" }),
    listServiceSecretNames: async () => [{ name: "API_TOKEN", created_at: "2027-01-01T00:00:00.000Z", updated_at: "2027-01-01T00:00:00.000Z" }],
    deleteServiceSecret: async (userId, serviceId, name) => ({ name, deleted: true })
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
  const putSecret = await call(app, "/api/n-rendering-power/native/services/s-1/secrets/API_TOKEN", { method: "PUT", body: JSON.stringify({ value: "private-secret-value" }) });
  assert.equal(putSecret.status, 200);
  assert.equal(putSecret.body.valueReturned, false);
  assert.equal(JSON.stringify(putSecret.body).includes("private-secret-value"), false);
  const listSecrets = await call(app, "/api/n-rendering-power/native/services/s-1/secrets");
  assert.deepEqual(listSecrets.body.secrets.map(secret => secret.name), ["API_TOKEN"]);
  const noConfirmation = await call(app, "/api/n-rendering-power/native/services/s-1/secrets/API_TOKEN", { method: "DELETE", body: JSON.stringify({}) });
  assert.equal(noConfirmation.status, 400);
  const deleted = await call(app, "/api/n-rendering-power/native/services/s-1/secrets/API_TOKEN", { method: "DELETE", body: JSON.stringify({ confirmName: "API_TOKEN" }) });
  assert.equal(deleted.status, 200);
});


test("native deployment API queues idempotently without starting execution", async () => {
  const created = [];
  const store = {
    createDeployment: async (userId, serviceId, key, sourceRevision) => {
      created.push({ userId, serviceId, key, sourceRevision });
      return { id: "d-1", service_id: serviceId, revision: 1, status: "queued", idempotentReplay: created.length > 1 };
    },
    listDeployments: async (userId, serviceId) => [{ id: "d-1", service_id: serviceId, status: "queued" }],
    getDeployment: async (userId, id) => id === "d-1" ? { id, status: "queued" } : null,
    listDeploymentEvents: async () => [{ to_status: "queued", event_type: "deployment.queued" }],
    getBuild: async (userId, id) => id === "d-1" ? { id: "b-1", deployment_id: id, status: "queued" } : null,
    listQueuedBuilds: async () => [{ id: "b-1", status: "queued" }],
    listBuildEvents: async () => [{ to_status: "queued", event_type: "build.queued" }],
    getRelease: async (userId, id) => id === "d-1" ? { id: "r-1", deployment_id: id, status: "queued" } : null,
    listReleaseEvents: async () => [{ to_status: "queued", event_type: "release.queued" }]
  };
  const app = makeApp("42", "42", store);
  const response = await call(app, "/api/n-rendering-power/native/services/s-1/deployments", {
    method: "POST", headers: { "Idempotency-Key": "client-request-0001" },
    body: JSON.stringify({ sourceRevision: "main-abc123" })
  });
  assert.equal(response.status, 202);
  assert.equal(response.body.queued, true);
  assert.equal(response.body.executionStarted, false);
  assert.equal(response.body.sourceCheckoutStarted, false);
  assert.equal(response.body.buildStarted, false);
  assert.equal(response.body.provisioningStarted, false);
  assert.equal(created[0].userId, "42");
  assert.equal(created[0].key, "client-request-0001");
  const list = await call(app, "/api/n-rendering-power/native/services/s-1/deployments");
  assert.equal(list.status, 200);
  const detail = await call(app, "/api/n-rendering-power/native/deployments/d-1");
  assert.equal(detail.status, 200);
  const events = await call(app, "/api/n-rendering-power/native/deployments/d-1/events");
  assert.equal(events.status, 200);
  const queue = await call(app, "/api/n-rendering-power/native/builds/queue");
  assert.equal(queue.status, 200);
  assert.equal(queue.body.executionEnabled, false);
  const build = await call(app, "/api/n-rendering-power/native/deployments/d-1/build");
  assert.equal(build.status, 200);
  assert.equal(build.body.build.status, "queued");
  assert.equal(build.body.executionStarted, false);
  const buildEvents = await call(app, "/api/n-rendering-power/native/deployments/d-1/build/events");
  assert.equal(buildEvents.status, 200);
  assert.equal(buildEvents.body.events[0].event_type, "build.queued");
  const release = await call(app, "/api/n-rendering-power/native/deployments/d-1/release");
  assert.equal(release.status, 200);
  assert.equal(release.body.release.status, "queued");
  assert.equal(release.body.runtimeProvisioningStarted, false);
  const releaseEvents = await call(app, "/api/n-rendering-power/native/deployments/d-1/release/events");
  assert.equal(releaseEvents.status, 200);
  assert.equal(releaseEvents.body.events[0].event_type, "release.queued");
});

test("native deployment API requires an idempotency key and hides foreign deployments", async () => {
  const store = {
    createDeployment: async () => { throw Object.assign(new Error("key required"), { status: 400, code: "N_RP_INVALID_IDEMPOTENCY_KEY" }); },
    getDeployment: async () => null
  };
  const app = makeApp("42", "42", store);
  const missingKey = await call(app, "/api/n-rendering-power/native/services/s-1/deployments", { method: "POST", body: JSON.stringify({}) });
  assert.equal(missingKey.status, 400);
  const foreign = await call(app, "/api/n-rendering-power/native/deployments/foreign-id");
  assert.equal(foreign.status, 404);
});


test("native provider readiness reports execution disabled until safe providers exist", async () => {
  const response = await call(makeApp(), "/api/n-rendering-power/native/providers/readiness");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.providers, []);
  assert.equal(response.body.readiness.buildReady, false);
  assert.equal(response.body.readiness.runtimeReady, false);
  assert.equal(response.body.readiness.executionEnabled, false);
});

test("native build monitor reports active observation while execution remains disabled", async () => {
  const app = express(); app.use(express.json());
  app.use("/api/n-rendering-power/native", createNativeNRenderingPowerRouter({
    authenticateToken: (req, res, next) => { req.user = { id: "owner-1" }; next(); },
    ownerDbUserId: "owner-1",
    buildMonitor: { getRuntimeState: () => ({ active: true, running: true, mode: "monitor-only", queueCount: 0, executionEnabled: false }) },
    buildWorker: { getRuntimeState: () => ({ active: true, running: true, mode: "execution-gated", executionEnabled: false }) }
  }));
  const response = await call(app, "/api/n-rendering-power/native/builds/monitor");
  assert.equal(response.status, 200);
  assert.equal(response.body.monitor.active, true);
  assert.equal(response.body.monitor.mode, "monitor-only");
  assert.equal(response.body.worker.active, true);
  assert.equal(response.body.worker.mode, "execution-gated");
  assert.equal(response.body.worker.executionEnabled, false);
  assert.equal(response.body.claimEnabled, false);
  assert.equal(response.body.provenanceVerifierConfigured, false);
  assert.equal(response.body.executionEnabled, false);
});


test("native deployment cancellation cancels queued build metadata without claiming execution was stopped", async () => {
  const transitions = [];
  let deploymentStatus = "queued";
  const store = {
    getDeployment: async (userId, id) => id === "d-cancel" ? { id, status: deploymentStatus } : null,
    cancelBuildRequest: async (...args) => { transitions.push(args); deploymentStatus = "cancelled"; return { id: "b-cancel", status: "cancelled" }; }
  };
  const app = makeApp("42", "42", store);
  const response = await call(app, "/api/n-rendering-power/native/deployments/d-cancel/cancel", { method: "POST", body: JSON.stringify({}) });
  assert.equal(response.status, 200);
  assert.equal(response.body.cancelled, true);
  assert.equal(response.body.deployment.status, "cancelled");
  assert.equal(response.body.executionStopped, false);
  assert.deepEqual(transitions, [["42", "d-cancel", "user_requested"]]);
});

test("native deployment cancellation rejects active releases and unknown deployments", async () => {
  const store = {
    getDeployment: async (_userId, id) => id === "d-live" ? { id, status: "live" } : null
  };
  const app = makeApp("42", "42", store);
  const live = await call(app, "/api/n-rendering-power/native/deployments/d-live/cancel", { method: "POST", body: JSON.stringify({}) });
  assert.equal(live.status, 409);
  assert.equal(live.body.code, "N_RP_DEPLOYMENT_NOT_CANCELLABLE");
  const missing = await call(app, "/api/n-rendering-power/native/deployments/missing/cancel", { method: "POST", body: JSON.stringify({}) });
  assert.equal(missing.status, 404);
});


test("native rollback API queues a new immutable-artifact release without executing it", async () => {
  const calls = [];
  const store = {
    createRollbackDeployment: async (...args) => {
      calls.push(args);
      return { id: "d-rollback", service_id: args[1], revision: 4, status: "deploying", artifact_digest: "sha256:" + "a".repeat(64), rollback_of: args[2], idempotentReplay: false };
    }
  };
  const app = makeApp("42", "42", store);
  const response = await call(app, "/api/n-rendering-power/native/services/s-1/rollback", {
    method: "POST",
    headers: { "Idempotency-Key": "rollback-request-0001" },
    body: JSON.stringify({ targetDeploymentId: "123e4567-e89b-12d3-a456-426614174000" })
  });
  assert.equal(response.status, 202);
  assert.equal(response.body.rollbackQueued, true);
  assert.equal(response.body.artifactRebuilt, false);
  assert.equal(response.body.executionStarted, false);
  assert.equal(response.body.runtimeProvisioningStarted, false);
  assert.equal(calls[0][0], "42");
  assert.equal(calls[0][1], "s-1");
  assert.equal(calls[0][3], "rollback-request-0001");
});

test("native rollback API validates target deployment identifiers", async () => {
  const app = makeApp("42", "42", { createRollbackDeployment: async () => { throw new Error("must not be called"); } });
  const response = await call(app, "/api/n-rendering-power/native/services/s-1/rollback", {
    method: "POST", body: JSON.stringify({ targetDeploymentId: "not-a-uuid" })
  });
  assert.equal(response.status, 400);
  assert.equal(response.body.code, "N_RP_INVALID_ROLLBACK_TARGET");
});


test("native service configuration API uses optimistic versions and exposes revision history", async () => {
  const calls = [];
  const store = {
    getService: async (_userId, id) => id === "s-versioned" ? { id, spec_version: 2 } : null,
    updateServiceSpec: async (...args) => { calls.push(args); return { id: args[1], spec: args[3], spec_version: 2 }; },
    listServiceSpecRevisions: async () => [{ version: 2 }, { version: 1 }]
  };
  const app = makeApp("42", "42", store);
  const update = await call(app, "/api/n-rendering-power/native/services/s-versioned/spec", {
    method: "PATCH",
    body: JSON.stringify({ expectedVersion: 1, spec: { name: "api", type: "web", runtime: "node", healthCheckPath: "/health" } })
  });
  assert.equal(update.status, 200);
  assert.equal(update.body.service.spec_version, 2);
  assert.equal(update.body.deploymentRequired, true);
  assert.equal(update.body.executionStarted, false);
  assert.equal(calls[0][0], "42");
  assert.equal(calls[0][2], 1);
  const history = await call(app, "/api/n-rendering-power/native/services/s-versioned/spec/revisions");
  assert.deepEqual(history.body.revisions.map(revision => revision.version), [2, 1]);
  const missing = await call(app, "/api/n-rendering-power/native/services/missing/spec/revisions");
  assert.equal(missing.status, 404);
});


test("native project audit API is owner-scoped and validates pagination", async () => {
  const calls = [];
  const store = { listAuditEvents: async (...args) => { calls.push(args); return [{ action: "service.spec_saved" }]; } };
  const app = makeApp("42", "42", store);
  const good = await call(app, "/api/n-rendering-power/native/projects/123e4567-e89b-12d3-a456-426614174000/audit?limit=20&offset=5");
  assert.equal(good.status, 200);
  assert.equal(good.body.events[0].action, "service.spec_saved");
  assert.deepEqual(calls[0], ["42", "123e4567-e89b-12d3-a456-426614174000", 20, 5]);
  const invalidPage = await call(app, "/api/n-rendering-power/native/projects/123e4567-e89b-12d3-a456-426614174000/audit?limit=1000");
  assert.equal(invalidPage.status, 400);
  const invalidId = await call(app, "/api/n-rendering-power/native/projects/not-a-uuid/audit");
  assert.equal(invalidId.status, 400);
});


test("native owner quota endpoint exposes aggregate usage and remaining hard capacity", async () => {
  const quota = {
    quotas: { maxServices: 100, maxInstances: 100, maxCpuCores: 64, maxMemoryMiB: 262144, maxDiskMiB: 1048576 },
    usage: { services: 2, instances: 3, cpuCores: 2, memoryMiB: 1024, diskMiB: 2048 },
    remaining: { services: 98, instances: 97, cpuCores: 62, memoryMiB: 261120, diskMiB: 1046528 }
  };
  const calls = [];
  const store = { getOwnerResourceQuota: async userId => { calls.push(userId); return quota; } };
  const denied = await call(makeApp("intruder", "owner-1", store), "/api/n-rendering-power/native/quota");
  assert.equal(denied.status, 403);
  const allowed = await call(makeApp("owner-1", "owner-1", store), "/api/n-rendering-power/native/quota");
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.policy, "owner-aggregate-hard-limits");
  assert.equal(allowed.body.usage.instances, 3);
  assert.equal(allowed.body.remaining.instances, 97);
  assert.deepEqual(calls, ["owner-1"]);
});
