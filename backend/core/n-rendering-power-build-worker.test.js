"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeBuildWorker } = require("./n-rendering-power-build-worker");

function fakeProviders({ executionEnabled = false, builder } = {}) {
  const provider = { stop: async () => {}, ...(builder || { id: "gvisor-builder", build: async () => ({ builderProviderId: "gvisor-builder" }) }) };
  return {
    readiness: () => ({ buildReady: true, executionEnabled, reason: "execution gate closed" }),
    list: () => [{ id: provider.id, kind: "builder" }],
    get: (kind, id) => kind === "builder" && id === provider.id ? provider : null
  };
}

function fakeStore(overrides = {}) {
  const calls = { claims: 0, heartbeats: 0, records: 0, failures: 0, releases: 0 };
  return {
    calls,
    buildClaimsEnabled: true,
    async claimNextBuild(workerId, ttl) {
      calls.claims++;
      return {
        id: "build-1", deployment_id: "deployment-1", leaseToken: "L".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node" },
        spec_version_snapshot: 3, lease_generation: 2, workerId, ttl
      };
    },
    async heartbeatBuildLease() { calls.heartbeats++; return { id: "build-1" }; },
    async recordBuildArtifact(_id, artifact, lease) { calls.records++; return { artifact_digest: artifact.digest, lease }; },
    async transitionBuild() { calls.failures++; return { status: "failed" }; },
    async releaseBuildLease() { calls.releases++; return { released: true }; },
    ...overrides
  };
}

test("native build worker is active by default but never claims work while execution gate is closed", async () => {
  const store = fakeStore();
  const worker = createNativeBuildWorker({ store, providers: fakeProviders() });
  assert.equal(worker.getRuntimeState().active, true);
  const result = await worker.processOnce();
  assert.equal(result.blocked, true);
  assert.equal(result.executionStarted, false);
  assert.equal(store.calls.claims, 0);
});

test("native build worker passes immutable queue snapshots and records only the matching builder artifact", async () => {
  const store = fakeStore();
  let buildInput;
  const providers = fakeProviders({
    executionEnabled: true,
    builder: {
      id: "gvisor-builder",
      async build(input) {
        buildInput = input;
        return {
          builderProviderId: "gvisor-builder",
          digest: "sha256:" + "a".repeat(64),
          reference: "registry.local/app@sha256:" + "a".repeat(64),
          sbomDigest: "sha256:" + "b".repeat(64),
          provenance: { builderId: "gvisor-builder", sourceRevision: "main-abc123" }
        };
      }
    }
  });
  const worker = createNativeBuildWorker({ store, providers, heartbeatIntervalMs: 10000 });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, true);
  assert.equal(result.buildId, "build-1");
  assert.equal(buildInput.buildId, "build-1");
  assert.equal(buildInput.sourceRevision, "main-abc123");
  assert.equal(buildInput.serviceSpecVersion, 3);
  assert.equal(Object.isFrozen(buildInput), true);
  assert.equal(store.calls.records, 1);
  assert.equal(store.calls.failures, 0);
});

test("native build worker fails the build when provider returns a different builder identity", async () => {
  const store = fakeStore();
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({ executionEnabled: true, builder: { id: "gvisor-builder", async build() { return { builderProviderId: "other-builder" }; } } })
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, false);
  assert.equal(result.errorCode, "N_RP_INVALID_BUILDER_RESULT");
  assert.equal(store.calls.records, 0);
  assert.equal(store.calls.failures, 1);
});

test("native build worker aborts artifact acceptance after heartbeat lease loss", async () => {
  const store = fakeStore({
    async heartbeatBuildLease() {
      this.calls.heartbeats++;
      throw Object.assign(new Error("lease lost"), { code: "N_RP_BUILD_LEASE_LOST" });
    }
  });
  let heartbeat;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build(input) {
          heartbeat();
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(input.signal.aborted, true);
          return { builderProviderId: "gvisor-builder" };
        }
      }
    }),
    setIntervalFn(fn) { heartbeat = fn; return { unref() {} }; },
    clearIntervalFn() {}
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, false);
  assert.equal(result.errorCode, "N_RP_BUILD_LEASE_LOST");
  assert.equal(store.calls.records, 0);
  assert.equal(store.calls.failures, 0, "a worker that lost its lease cannot write a terminal state");
});

test("native build worker times out long builds and records failure only while lease remains valid", async () => {
  const store = fakeStore();
  let timeout;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build(input) {
          timeout();
          assert.equal(input.signal.aborted, true);
          return { builderProviderId: "gvisor-builder" };
        }
      }
    }),
    setTimeoutFn(fn) { timeout = fn; return { unref() {} }; },
    clearTimeoutFn() {},
    maxBuildDurationMs: 60000
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, false);
  assert.equal(result.errorCode, "N_RP_BUILD_TIMEOUT");
  assert.equal(store.calls.records, 0);
  assert.equal(store.calls.failures, 1);
});

test("native build worker releases its loop and stops a builder that ignores abort after timeout", async () => {
  const store = fakeStore();
  let timeout;
  let stopCalls = 0;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build() {
          timeout();
          return new Promise(() => {});
        },
        async stop() { stopCalls++; }
      }
    }),
    setTimeoutFn(fn) { timeout = fn; return { unref() {} }; },
    clearTimeoutFn() {},
    setIntervalFn() { return { unref() {} }; },
    clearIntervalFn() {},
    maxBuildDurationMs: 60000
  });
  const result = await Promise.race([
    worker.processOnce(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("worker remained blocked")), 1000))
  ]);
  assert.equal(result.succeeded, false);
  assert.equal(result.errorCode, "N_RP_BUILD_TIMEOUT");
  assert.equal(store.calls.records, 0);
  assert.equal(store.calls.failures, 1);
  assert.equal(stopCalls, 1);
});

test("native build worker blocks further claims when builder termination cannot be confirmed", async () => {
  const store = fakeStore();
  let timeout;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build() { timeout(); return new Promise(() => {}); },
        async stop() { throw Object.assign(new Error("stop failed"), { code: "N_RP_BUILDER_STOP_FAILED" }); }
      }
    }),
    setTimeoutFn(fn) { timeout = fn; return { unref() {} }; },
    clearTimeoutFn() {},
    setIntervalFn() { return { unref() {} }; },
    clearIntervalFn() {}
  });
  const first = await worker.processOnce();
  assert.equal(first.errorCode, "N_RP_BUILD_TIMEOUT");
  await new Promise(resolve => setImmediate(resolve));
  const second = await worker.processOnce();
  assert.equal(second.blocked, true);
  assert.equal(second.reason, "N_RP_BUILDER_STOP_PENDING");
  assert.equal(worker.getRuntimeState().terminationBlocked, true);
  assert.equal(store.calls.claims, 1);
});

test("native build worker releases its lease during graceful shutdown", async () => {
  const store = fakeStore();
  let startedResolve;
  const started = new Promise(resolve => { startedResolve = resolve; });
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build(input) {
          startedResolve();
          return new Promise((resolve, reject) => {
            if (input.signal.aborted) reject(input.signal.reason);
            else input.signal.addEventListener("abort", () => reject(input.signal.reason), { once: true });
          });
        }
      }
    }),
    setIntervalFn() { return { unref() {} };
    },
    clearIntervalFn() {},
    setTimeoutFn() { return { unref() {} };
    },
    clearTimeoutFn() {}
  });
  const pending = worker.processOnce();
  await started;
  worker.stop();
  const result = await pending;
  assert.equal(result.succeeded, false);
  assert.equal(store.calls.releases, 1);
  assert.equal(store.calls.failures, 0);
});

test("native build worker rejects malformed worker identity and incomplete store contracts", () => {
  assert.throws(() => createNativeBuildWorker({ store: fakeStore(), providers: fakeProviders(), workerId: "x" }), /identity is invalid/);
  assert.throws(() => createNativeBuildWorker({ store: {}, providers: fakeProviders() }), /complete fenced build-store contract/);
});
