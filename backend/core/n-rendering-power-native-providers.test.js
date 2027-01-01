"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeProviderRegistry, createNativeReconciler } = require("./n-rendering-power-native-providers");

test("native provider registry rejects unverified or non-zero-cost providers", () => {
  const registry = createNativeProviderRegistry();
  const builder = { id: "local-builder", costClass: "zero-cost-local", isolationVerified: false, build() {}, inspect() {}, stop() {} };
  assert.throws(() => registry.register("builder", builder), /isolation has not been independently verified/);
  assert.throws(() => registry.register("builder", { ...builder, isolationVerified: true, costClass: "free-tier" }), /non-local providers/);
  assert.deepEqual(registry.list(), []);
});

test("native provider registry validates interfaces and reports readiness without enabling execution", () => {
  const registry = createNativeProviderRegistry();
  assert.throws(() => registry.register("builder", { id: "bad-provider", costClass: "zero-cost-local", isolationVerified: true, build() {} }), /missing inspect/);
  assert.throws(() => registry.register("runtime", { id: "bad-runtime", costClass: "zero-cost-local", isolationVerified: true, deploy() {}, inspect() {}, stop() {} }), /missing healthCheck/);
  registry.register("builder", { id: "local-builder", costClass: "zero-cost-local", isolationVerified: true, build() {}, inspect() {}, stop() {} });
  registry.register("runtime", { id: "local-runtime", costClass: "zero-cost-local", isolationVerified: true, deploy() {}, inspect() {}, healthCheck() {}, stop() {} });
  assert.equal(registry.list().length, 2);
  assert.equal(registry.readiness().deployReady, false);
  registry.register("ingress", { id: "local-ingress", costClass: "zero-cost-local", isolationVerified: true, publish() {}, inspect() {}, healthCheck() {}, unpublish() {} });
  assert.equal(registry.readiness().deployReady, true);
  assert.equal(registry.readiness().executionEnabled, false);
});

test("native reconciler fails closed and never claims or executes queued work", async () => {
  let queueReads = 0;
  const store = { listQueuedDeployments: async () => { queueReads++; return [{ id: "deployment-1" }]; } };
  const providers = createNativeProviderRegistry();
  const reconciler = createNativeReconciler({ store, providers });
  const result = await reconciler.reconcileOnce();
  assert.equal(result.processed, false);
  assert.equal(result.blocked, true);
  assert.equal(result.executionStarted, false);
  assert.equal(queueReads, 0);
});


test("native provider registry defines database, storage, ingress and observability contracts", () => {
  const registry = createNativeProviderRegistry();
  const contracts = {
    database: { id: "db-local", costClass: "zero-cost-local", isolationVerified: true, provision() {}, inspect() {}, backup() {}, restore() {}, stop() {} },
    storage: { id: "storage-local", costClass: "zero-cost-local", isolationVerified: true, provision() {}, inspect() {}, mount() {}, snapshot() {}, stop() {} },
    ingress: { id: "ingress-local", costClass: "zero-cost-local", isolationVerified: true, publish() {}, inspect() {}, healthCheck() {}, unpublish() {} },
    observability: { id: "observe-local", costClass: "zero-cost-local", isolationVerified: true, readLogs() {}, readMetrics() {}, configureAlerts() {}, inspect() {} }
  };
  for (const [kind, provider] of Object.entries(contracts)) registry.register(kind, provider);
  const readiness = registry.readiness();
  assert.equal(readiness.databaseReady, true);
  assert.equal(readiness.storageReady, true);
  assert.equal(readiness.ingressReady, true);
  assert.equal(readiness.observabilityReady, true);
  assert.equal(readiness.executionEnabled, false);
  assert.throws(() => registry.register("database", { id: "db-bad", costClass: "zero-cost-local", isolationVerified: true, provision() {}, inspect() {}, backup() {}, stop() {} }), /missing restore/);
});
