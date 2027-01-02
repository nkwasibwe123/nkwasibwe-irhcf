"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeProviderRegistry, createNativeReconciler } = require("./n-rendering-power-native-providers");

function verifiedBuilderVerifier() {
  const verifier = () => true;
  Object.defineProperty(verifier, "configured", { value: true });
  return verifier;
}

function builderIsolationEvidence() {
  return {
    profile: "gvisor",
    verifiedAt: "2027-01-01T00:00:00.000Z",
    auditReference: "audit://host-isolation/verified-001",
    keyId: "test-host-key-01",
    signature: "A".repeat(86),
    hostBoundaryVerified: true,
    networkEgressPolicy: "deny-by-default",
    ephemeralWorkspace: true,
    readOnlyRootFilesystem: true,
    noNewPrivileges: true,
    dropAllCapabilities: true,
    dockerSocketMounted: false,
    hostPathMounts: false,
    credentialIsolation: true,
    networkNamespaceIsolated: true,
    processNamespaceIsolated: true,
    mountNamespaceIsolated: true,
    resourceLimits: { cpuMillis: 2000, memoryMiB: 2048, diskMiB: 4096, pids: 256 }
  };
}

test("native provider registry rejects unverified or non-zero-cost providers", () => {
  const registry = createNativeProviderRegistry();
  const builder = { id: "local-builder", costClass: "zero-cost-local", isolationVerified: false, build() {}, inspect() {}, stop() {} };
  assert.throws(() => registry.register("builder", builder), /isolation has not been independently verified/);
  assert.throws(() => registry.register("builder", { ...builder, isolationVerified: true, costClass: "free-tier" }), /non-local providers/);
  assert.deepEqual(registry.list(), []);
  assert.equal(registry.readiness().builderIsolationVerifierConfigured, false);
});

test("native provider registry validates interfaces and reports readiness without enabling execution", () => {
  const registry = createNativeProviderRegistry({ verifyBuilderIsolation: verifiedBuilderVerifier() });
  assert.throws(() => registry.register("builder", { id: "bad-provider", costClass: "zero-cost-local", isolationVerified: true, build() {} }), /missing inspect/);
  assert.throws(() => registry.register("runtime", { id: "bad-runtime", costClass: "zero-cost-local", isolationVerified: true, deploy() {}, inspect() {}, stop() {} }), /missing healthCheck/);
  registry.register("builder", { id: "local-builder", costClass: "zero-cost-local", isolationVerified: true, isolationEvidence: builderIsolationEvidence(), build() {}, inspect() {}, stop() {} });
  registry.register("runtime", { id: "local-runtime", costClass: "zero-cost-local", isolationVerified: true, deploy() {}, inspect() {}, healthCheck() {}, stop() {} });
  assert.equal(registry.list().length, 2);
  assert.equal(registry.readiness().deployReady, false);
  assert.equal(registry.readiness().builderIsolationVerifierConfigured, true);
  registry.register("ingress", { id: "local-ingress", costClass: "zero-cost-local", isolationVerified: true, publish() {}, inspect() {}, healthCheck() {}, unpublish() {} });
  assert.equal(registry.readiness().providerSetReady, true);
  assert.equal(registry.readiness().deployReady, false);
  assert.equal(registry.readiness().executionEnabled, false);
});

test("native builder registration requires complete isolation evidence and independent verification", () => {
  const unverified = createNativeProviderRegistry();
  const base = { id: "local-builder", costClass: "zero-cost-local", isolationVerified: true, isolationEvidence: builderIsolationEvidence(), build() {}, inspect() {}, stop() {} };
  assert.throws(() => unverified.register("builder", base), /independent host isolation verifier/);
  const verifier = createNativeProviderRegistry({ verifyBuilderIsolation: verifiedBuilderVerifier() });
  assert.throws(() => verifier.register("builder", { ...base, isolationEvidence: { ...builderIsolationEvidence(), dockerSocketMounted: true } }), /evidence is incomplete|invalid isolation evidence fields/);
  assert.throws(() => verifier.register("builder", { ...base, isolationEvidence: { ...builderIsolationEvidence(), profile: "rootless-container" } }), /isolation evidence is incomplete or invalid fields/);
  assert.throws(() => verifier.register("builder", { ...base, isolationEvidence: { ...builderIsolationEvidence(), unexpectedCredentialField: "never-accept" } }), /evidence is incomplete|invalid isolation evidence fields/);
  assert.throws(() => verifier.register("builder", { ...base, isolationEvidence: { ...builderIsolationEvidence(), resourceLimits: { cpuMillis: 1, memoryMiB: 32, diskMiB: 32, pids: 1 } } }), /evidence is incomplete|invalid isolation evidence fields/);
  assert.deepEqual(verifier.register("builder", base), { registered: true, kind: "builder", id: "local-builder" });
  base.isolationEvidence.dockerSocketMounted = true;
  const registered = verifier.get("builder", "local-builder");
  assert.equal(registered.isolationEvidence.dockerSocketMounted, false);
  assert.equal(Object.isFrozen(registered.isolationEvidence), true);
  assert.equal(Object.isFrozen(registered.isolationEvidence.resourceLimits), true);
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


test("native runtime health attestations are provider-issued, release-bound and single-use", async () => {
  const registry = createNativeProviderRegistry();
  await assert.rejects(
    () => registry.checkReleaseHealth("missing-runtime", { releaseId: "r1", endpoint: "http://api.internal", artifactDigest: "sha256:" + "a".repeat(64) }),
    error => error.code === "N_RP_RUNTIME_PROVIDER_NOT_REGISTERED"
  );
  registry.register("runtime", {
    id: "runtime-proof", costClass: "zero-cost-local", isolationVerified: true,
    deploy() {}, inspect() {}, stop() {},
    healthCheck: async target => {
      assert.equal(target.releaseId, "release-1");
      assert.equal(target.artifactDigest, "sha256:" + "a".repeat(64));
      return { healthy: true, statusCode: 200, latencyMs: 12 };
    }
  });
  const attestation = await registry.checkReleaseHealth("runtime-proof", {
    releaseId: "release-1", endpoint: "http://api.internal:3000",
    artifactDigest: "sha256:" + "a".repeat(64), healthCheckPath: "/health"
  });
  const { isNativeRuntimeHealthAttestation, consumeNativeRuntimeHealthAttestation } = require("./n-rendering-power-native-providers");
  assert.equal(isNativeRuntimeHealthAttestation(attestation), true);
  assert.equal(attestation.providerId, "runtime-proof");
  assert.equal(attestation.result.healthy, true);
  assert.equal(consumeNativeRuntimeHealthAttestation(attestation), true);
  assert.equal(consumeNativeRuntimeHealthAttestation(attestation), false);
  await assert.rejects(
    () => registry.checkReleaseHealth("runtime-proof", { releaseId: "release-1", endpoint: "http://api.internal:3000", artifactDigest: "invalid" }),
    error => error.code === "N_RP_INVALID_HEALTH_TARGET"
  );
});

test("native runtime provider cannot attest malformed health payloads", async () => {
  const registry = createNativeProviderRegistry();
  registry.register("runtime", {
    id: "runtime-invalid", costClass: "zero-cost-local", isolationVerified: true,
    deploy() {}, inspect() {}, stop() {}, healthCheck: async () => ({ healthy: true, apiToken: "secret" })
  });
  await assert.rejects(
    () => registry.checkReleaseHealth("runtime-invalid", { releaseId: "release-2", endpoint: "http://api.internal", artifactDigest: "sha256:" + "b".repeat(64) }),
    error => error.code === "N_RP_INVALID_PROVIDER_HEALTH_RESULT"
  );
});


test("native provider registration rejects getters, symbol keys and custom prototypes without invoking them", () => {
  const registry = createNativeProviderRegistry();
  let getterCalls = 0;
  const accessorProvider = { costClass: "zero-cost-local", isolationVerified: true, build() {}, inspect() {}, stop() {} };
  Object.defineProperty(accessorProvider, "id", { enumerable: true, get() { getterCalls++; return "unsafe-builder"; } });
  assert.throws(() => registry.register("builder", accessorProvider), /accessor properties/);
  assert.equal(getterCalls, 0);
  const symbolProvider = { id: "symbol-builder", costClass: "zero-cost-local", isolationVerified: true, build() {}, inspect() {}, stop() {} };
  symbolProvider[Symbol("hidden")] = true;
  assert.throws(() => registry.register("builder", symbolProvider), /symbol keys/);
  const customPrototype = Object.assign(Object.create({ inherited: true }), { id: "prototype-builder", costClass: "zero-cost-local", isolationVerified: true, build() {}, inspect() {}, stop() {} });
  assert.throws(() => registry.register("builder", customPrototype), /custom prototype/);
  assert.deepEqual(registry.list(), []);
});

test("builder isolation evidence rejects accessor-backed nested records without invoking getters", () => {
  const registry = createNativeProviderRegistry({ verifyBuilderIsolation: verifiedBuilderVerifier() });
  const evidence = builderIsolationEvidence();
  let getterCalls = 0;
  Object.defineProperty(evidence, "auditReference", { enumerable: true, get() { getterCalls++; return "audit://forged"; } });
  assert.throws(() => registry.register("builder", { id: "getter-evidence", costClass: "zero-cost-local", isolationVerified: true, isolationEvidence: evidence, build() {}, inspect() {}, stop() {} }), /accessor properties/);
  assert.equal(getterCalls, 0);
  assert.deepEqual(registry.list(), []);
});


test("runtime health checks reject accessor-backed targets and provider results without invoking getters", async () => {
  const registry = createNativeProviderRegistry();
  let targetGetterCalls = 0;
  let resultGetterCalls = 0;
  registry.register("runtime", {
    id: "runtime-accessors", costClass: "zero-cost-local", isolationVerified: true,
    deploy() {}, inspect() {}, stop() {},
    healthCheck: async () => {
      const result = { statusCode: 200 };
      Object.defineProperty(result, "healthy", { enumerable: true, get() { resultGetterCalls++; return true; } });
      return result;
    }
  });
  const target = { releaseId: "release-safe", endpoint: "http://service.internal", artifactDigest: "sha256:" + "c".repeat(64) };
  Object.defineProperty(target, "healthCheckPath", { enumerable: true, get() { targetGetterCalls++; return "/health"; } });
  await assert.rejects(() => registry.checkReleaseHealth("runtime-accessors", target), error => error.code === "N_RP_INVALID_HEALTH_TARGET");
  assert.equal(targetGetterCalls, 0);
  await assert.rejects(() => registry.checkReleaseHealth("runtime-accessors", { releaseId: "release-safe", endpoint: "http://service.internal", artifactDigest: "sha256:" + "c".repeat(64) }), error => error.code === "N_RP_INVALID_PROVIDER_HEALTH_RESULT");
  assert.equal(resultGetterCalls, 0);
});


test("runtime health target and provider result snapshots never invoke proxy get traps", async () => {
  const registry = createNativeProviderRegistry();
  let getTrapCalls = 0;
  registry.register("runtime", {
    id: "runtime-proxy-safe", costClass: "zero-cost-local", isolationVerified: true,
    deploy() {}, inspect() {}, stop() {},
    healthCheck: async target => {
      assert.equal(target.releaseId, "release-proxy");
      return new Proxy({ healthy: true, statusCode: 204, latencyMs: 4 }, {
        get() { getTrapCalls++; throw new Error("provider result get trap must not run"); }
      });
    }
  });
  const target = new Proxy({
    releaseId: "release-proxy",
    endpoint: "http://service.internal",
    artifactDigest: "sha256:" + "d".repeat(64)
  }, {
    get() { getTrapCalls++; throw new Error("target get trap must not run"); }
  });
  const attestation = await registry.checkReleaseHealth("runtime-proxy-safe", target);
  assert.equal(attestation.releaseId, "release-proxy");
  assert.equal(attestation.result.healthy, true);
  assert.equal(attestation.result.statusCode, 204);
  assert.equal(getTrapCalls, 0, "health-check validation must use own data descriptors");
  const extraField = { releaseId: "release-proxy", endpoint: "http://service.internal", artifactDigest: "sha256:" + "d".repeat(64), extra: true };
  await assert.rejects(
    () => registry.checkReleaseHealth("runtime-proxy-safe", extraField),
    error => error.code === "N_RP_INVALID_HEALTH_TARGET" && error.status === 400
  );
});

test("runtime health targets enforce bounded release IDs, endpoints and normalized health paths", async () => {
  const registry = createNativeProviderRegistry();
  let healthCalls = 0;
  registry.register("runtime", {
    id: "runtime-target-bounds", costClass: "zero-cost-local", isolationVerified: true,
    deploy() {}, inspect() {}, stop() {},
    healthCheck: async () => { healthCalls++; return { healthy: true, statusCode: 200 }; }
  });
  const digest = "sha256:" + "e".repeat(64);
  const base = { releaseId: "release-bounds", endpoint: "http://service.internal:3000", artifactDigest: digest };
  const invalidTargets = [
    { ...base, releaseId: "x" },
    { ...base, releaseId: "release with spaces" },
    { ...base, endpoint: "http://service.internal/" + "a".repeat(2050) },
    { ...base, endpoint: "http://service.internal/health\\nprobe" },
    { ...base, healthCheckPath: "/api/../admin" },
    { ...base, healthCheckPath: "/%2e%2e/admin" },
    { ...base, healthCheckPath: "/health?token=secret" },
    { ...base, healthCheckPath: "/health#fragment" },
    { ...base, healthCheckPath: "/health\\\\admin" }
  ];
  for (const target of invalidTargets) {
    await assert.rejects(
      () => registry.checkReleaseHealth("runtime-target-bounds", target),
      error => error.status === 400 && error.code === "N_RP_INVALID_HEALTH_TARGET"
    );
  }
  assert.equal(healthCalls, 0, "invalid targets must be rejected before invoking the runtime provider");
  const valid = await registry.checkReleaseHealth("runtime-target-bounds", { ...base, healthCheckPath: "/health/live" });
  assert.equal(valid.result.healthy, true);
  assert.equal(healthCalls, 1);
});


test("native provider lookups reject coercive and malformed identifiers before registry access", async () => {
  const registry = createNativeProviderRegistry();
  let coercionCalls = 0;
  const hostile = { toString() { coercionCalls++; return "runtime-safe"; } };
  for (const providerId of [hostile, new String("runtime-safe"), "", "bad provider", "x".repeat(64)]) {
    await assert.rejects(
      () => registry.checkReleaseHealth(providerId, {
        releaseId: "release-safe",
        endpoint: "http://service.internal",
        artifactDigest: "sha256:" + "f".repeat(64)
      }),
      error => error.status === 400 && error.code === "N_RP_INVALID_RUNTIME_PROVIDER"
    );
    assert.equal(registry.get("runtime", providerId), null);
  }
  assert.equal(coercionCalls, 0, "provider ID coercion hooks must never execute");
});
