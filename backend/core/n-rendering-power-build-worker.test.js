"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeBuildWorker } = require("./n-rendering-power-build-worker");

function fakeProviders({ executionEnabled = false, builder } = {}) {
  const provider = { stop: async () => ({ terminated: true, reaped: true }), ...(builder || { id: "gvisor-builder", build: async () => ({ builderProviderId: "gvisor-builder" }) }) };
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
        async stop() { stopCalls++; return { terminated: true, reaped: true }; }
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

test("native build worker releases a claim that arrives while shutdown is draining", async () => {
  let resolveClaim;
  const claimPending = new Promise(resolve => { resolveClaim = resolve; });
  const store = fakeStore({ claimNextBuild: async () => claimPending });
  let buildCalls = 0;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: { id: "gvisor-builder", async build() { buildCalls++; return { builderProviderId: "gvisor-builder" }; } }
    })
  });
  const pending = worker.processOnce();
  await new Promise(resolve => setImmediate(resolve));
  const draining = worker.stop();
  resolveClaim({
    id: "build-shutdown-race", deployment_id: "deployment-1",
    leaseToken: "L".repeat(48), source_revision: "main-abc123",
    spec_snapshot: { runtime: "node" }, spec_version_snapshot: 3,
    lease_generation: 2
  });
  await draining;
  const result = await pending;
  assert.equal(result.reason, "N_RP_BUILD_WORKER_STOPPING");
  assert.equal(buildCalls, 0);
  assert.equal(store.calls.releases, 1);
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

test("native build worker resolves public repository DNS and passes only a pinned HTTPS lookup to the builder", async () => {
  const store = fakeStore({
    async claimNextBuild(workerId, ttl) {
      this.calls.claims++;
      return {
        id: "build-source-1", deployment_id: "deployment-1", leaseToken: "S".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node", repo: "https://github.com/org/repo.git", ports: [3000] },
        spec_version_snapshot: 4, lease_generation: 1, attempt_count: 1, workerId, ttl
      };
    }
  });
  let input;
  const target = {
    protocol: "https:", hostname: "github.com", port: 443, pathname: "/org/repo.git",
    sourceUrl: "https://github.com/org/repo.git",
    addresses: [{ address: "140.82.112.4", family: 4 }]
  };
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build(value) { input = value; return { builderProviderId: "gvisor-builder", digest: "sha256:" + "a".repeat(64) }; }
      }
    }),
    resolveSourceTarget: async url => {
      if (url === target.sourceUrl) return target;
      assert.equal(url, "https://codeload.github.com/org/repo/zip/refs/heads/main");
      return { ...target, hostname: "codeload.github.com", sourceUrl: url };
    }
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, true);
  assert.deepEqual(input.sourceTarget, target);
  assert.equal(Object.isFrozen(input.sourceTarget), true);
  assert.equal(Object.isFrozen(input.sourceTarget.addresses), true);
  assert.equal(Object.isFrozen(input.serviceSpec.ports), true);
  assert.equal(typeof input.sourceLookup, "function");
  assert.equal(input.serviceSpec.repo, undefined, "raw repository URL must not be passed in the unpinned service spec");
  const pinned = await new Promise((resolve, reject) => input.sourceLookup("github.com", {}, (error, address, family) => error ? reject(error) : resolve({ address, family })));
  assert.deepEqual(pinned, { address: "140.82.112.4", family: 4 });
  const redirect = await input.resolveSourceRedirect("https://codeload.github.com/org/repo/zip/refs/heads/main");
  assert.equal(redirect.target.hostname, "codeload.github.com");
  assert.equal(typeof redirect.lookup, "function");
});

test("native build worker exposes the bounded pinned HTTPS transport with the worker abort signal", async () => {
  const store = fakeStore({
    async claimNextBuild(workerId, ttl) {
      return {
        id: "build-source-transport", deployment_id: "deployment-1", leaseToken: "V".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node", repo: "https://github.com/org/repo.git" },
        spec_version_snapshot: 5, lease_generation: 2, attempt_count: 1, workerId, ttl
      };
    }
  });
  let input;
  let transportCall;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build(value) {
          input = value;
          const response = await value.fetchSource("https://github.com/org/repo/archive/main.zip", {
            method: "GET", maxBytes: 4096, timeoutMs: 5000
          });
          assert.equal(response.statusCode, 200);
          return { builderProviderId: "gvisor-builder", digest: "sha256:" + "c".repeat(64) };
        }
      }
    }),
    resolveSourceTarget: async url => ({
      protocol: "https:", hostname: new URL(url).hostname, port: 443,
      pathname: new URL(url).pathname, sourceUrl: url,
      addresses: [{ address: "140.82.112.4", family: 4 }]
    }),
    fetchSourceTransport: async (url, options) => {
      transportCall = { url, options };
      return { statusCode: 200, headers: {}, body: Buffer.from("archive") };
    }
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, true);
  assert.equal(typeof input.fetchSource, "function");
  assert.equal(transportCall.url, "https://github.com/org/repo/archive/main.zip");
  assert.equal(transportCall.options.method, "GET");
  assert.equal(transportCall.options.maxBytes, 4096);
  assert.equal(transportCall.options.timeoutMs, 5000);
  assert.equal(transportCall.options.signal, input.signal);
  assert.equal(typeof transportCall.options.resolveTarget, "function");
});

test("native build worker prevents source transport from fetching unrelated public hosts", async () => {
  const store = fakeStore({
    async claimNextBuild(workerId, ttl) {
      return {
        id: "build-source-host-boundary", deployment_id: "deployment-1", leaseToken: "W".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node", repo: "https://github.com/org/repo.git" },
        spec_version_snapshot: 5, lease_generation: 2, attempt_count: 1, workerId, ttl
      };
    }
  });
  let transportCalls = 0;
  let builderInput;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build(input) {
          builderInput = input;
          await assert.rejects(
            () => input.fetchSource("https://attacker.example/collect?data=source", { method: "GET" }),
            error => error.code === "N_RP_SOURCE_HOST_BLOCKED"
          );
          await assert.rejects(
            () => input.fetchSource("https://github.com/another-owner/private-repo/archive/main.zip", { method: "GET" }),
            error => error.code === "N_RP_SOURCE_PATH_BLOCKED"
          );
          const response = await input.fetchSource("https://codeload.github.com/org/repo/archive/main.zip", { method: "GET" });
          assert.equal(response.statusCode, 200);
          return { builderProviderId: "gvisor-builder", digest: "sha256:" + "d".repeat(64) };
        }
      }
    }),
    resolveSourceTarget: async url => ({
      protocol: "https:", hostname: new URL(url).hostname, port: 443,
      pathname: new URL(url).pathname, sourceUrl: url,
      addresses: [{ address: "140.82.112.4", family: 4 }]
    }),
    fetchSourceTransport: async (url, options) => {
      transportCalls++;
      await options.resolveTarget(url);
      await assert.rejects(
        () => options.resolveTarget("https://attacker.example/redirected-source"),
        error => error.code === "N_RP_SOURCE_HOST_BLOCKED"
      );
      return { statusCode: 200, headers: {}, body: Buffer.from("archive") };
    }
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, true);
  assert.equal(transportCalls, 1);
  assert.equal(builderInput.sourceTarget.hostname, "github.com");
});

test("native build worker rejects encoded path separators, dot bytes, and malformed escapes", async () => {
  const store = fakeStore({
    async claimNextBuild(workerId, ttl) {
      return {
        id: "build-source-encoded-path", deployment_id: "deployment-1", leaseToken: "Y".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node", repo: "https://github.com/org/repo.git" },
        spec_version_snapshot: 5, lease_generation: 2, attempt_count: 1, workerId, ttl
      };
    }
  });
  let transportCalls = 0;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build(input) {
          for (const path of [
            "https://github.com/org%2Frepo/archive/main.zip",
            "https://github.com/org/repo%2f..%2fother/archive/main.zip",
            "https://github.com/org/repo/%2e%2e/other/archive/main.zip",
            "https://github.com/org/repo/%5c..%5cother/archive/main.zip",
            "https://github.com/org/repo/%ZZ/archive/main.zip",
            "https://github.com/org/repo/%252e%252e/archive/main.zip"
          ]) {
            await assert.rejects(
              () => input.fetchSource(path, { method: "GET" }),
              error => error.code === "N_RP_SOURCE_PATH_BLOCKED"
            );
          }
          await assert.rejects(
            () => input.fetchSource("https://github.com/org/repo\\archive/main.zip", { method: "GET" }),
            error => error.code === "N_RP_SOURCE_URL_INVALID"
          );
          const response = await input.fetchSource("https://github.com/org/repo/archive/main.zip", { method: "GET" });
          assert.equal(response.statusCode, 200);
          return { builderProviderId: "gvisor-builder", digest: "sha256:" + "f".repeat(64) };
        }
      }
    }),
    resolveSourceTarget: async url => ({
      protocol: "https:", hostname: new URL(url).hostname, port: 443,
      pathname: new URL(url).pathname, sourceUrl: url,
      addresses: [{ address: "140.82.112.4", family: 4 }]
    }),
    fetchSourceTransport: async (url, options) => {
      transportCalls++;
      await options.resolveTarget(url);
      return { statusCode: 200, headers: {}, body: Buffer.from("archive") };
    }
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, true);
  assert.equal(transportCalls, 1, "only the canonical repository path reaches the transport");
});

test("native build worker rejects encoded repository path configuration before builder execution", async () => {
  const store = fakeStore({
    async claimNextBuild(workerId, ttl) {
      return {
        id: "build-source-invalid-repository-path", deployment_id: "deployment-1", leaseToken: "Z".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node", repo: "https://github.com/org%2Frepo.git" },
        spec_version_snapshot: 5, lease_generation: 2, attempt_count: 1, workerId, ttl
      };
    }
  });
  let builderCalls = 0;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: { id: "gvisor-builder", async build() { builderCalls++; return { builderProviderId: "gvisor-builder" }; } }
    }),
    resolveSourceTarget: async url => ({
      protocol: "https:", hostname: new URL(url).hostname, port: 443,
      pathname: new URL(url).pathname, sourceUrl: url,
      addresses: [{ address: "140.82.112.4", family: 4 }]
    })
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, false);
  assert.equal(result.errorCode, "N_RP_SOURCE_URL_INVALID");
  assert.equal(builderCalls, 0);
});

test("native build worker grants the GitHub archive host exception only to GitHub repositories", async () => {
  const store = fakeStore({
    async claimNextBuild(workerId, ttl) {
      return {
        id: "build-source-provider-boundary", deployment_id: "deployment-1", leaseToken: "X".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node", repo: "https://gitlab.com/group/repo.git" },
        spec_version_snapshot: 5, lease_generation: 2, attempt_count: 1, workerId, ttl
      };
    }
  });
  let transportCalls = 0;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build(input) {
          await assert.rejects(
            () => input.fetchSource("https://codeload.github.com/group/repo/archive/main.zip", { method: "GET" }),
            error => error.code === "N_RP_SOURCE_HOST_BLOCKED"
          );
          return { builderProviderId: "gvisor-builder", digest: "sha256:" + "e".repeat(64) };
        }
      }
    }),
    resolveSourceTarget: async url => ({
      protocol: "https:", hostname: new URL(url).hostname, port: 443,
      pathname: new URL(url).pathname, sourceUrl: url,
      addresses: [{ address: "172.65.251.78", family: 4 }]
    }),
    fetchSourceTransport: async (url, options) => {
      transportCalls++;
      await options.resolveTarget(url);
      return { statusCode: 200, headers: {}, body: Buffer.from("archive") };
    }
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, true);
  assert.equal(transportCalls, 0);
});

test("native build worker blocks source DNS rebinding and does not wedge when resolution fails", async () => {
  const store = fakeStore({
    async claimNextBuild(workerId, ttl) {
      this.calls.claims++;
      return {
        id: "build-source-2", deployment_id: "deployment-1", leaseToken: "T".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node", repo: "https://github.com/org/repo.git" },
        spec_version_snapshot: 4, lease_generation: 1, attempt_count: 1, workerId, ttl
      };
    }
  });
  let builderCalls = 0;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: { id: "gvisor-builder", async build() { builderCalls++; return { builderProviderId: "gvisor-builder" }; } }
    }),
    resolveSourceTarget: async () => { throw Object.assign(new Error("mixed public/private DNS answers"), { code: "N_RP_SOURCE_ADDRESS_BLOCKED" }); }
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, false);
  assert.equal(result.errorCode, "N_RP_SOURCE_ADDRESS_BLOCKED");
  assert.equal(builderCalls, 0);
  assert.equal(store.calls.failures, 1);
  assert.equal(worker.getRuntimeState().terminationBlocked, false);
});

test("native build worker caps source redirect repinning at three hops", async () => {
  const store = fakeStore({
    async claimNextBuild(workerId, ttl) {
      return {
        id: "build-source-3", deployment_id: "deployment-1", leaseToken: "U".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node", repo: "https://github.com/org/repo.git" },
        spec_version_snapshot: 4, lease_generation: 1, attempt_count: 1, workerId, ttl
      };
    }
  });
  const target = {
    protocol: "https:", hostname: "github.com", port: 443, pathname: "/org/repo.git",
    sourceUrl: "https://github.com/org/repo.git",
    addresses: [{ address: "140.82.112.4", family: 4 }]
  };
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build(input) {
          await input.resolveSourceRedirect("https://github.com/a");
          await input.resolveSourceRedirect("https://github.com/b");
          await input.resolveSourceRedirect("https://github.com/c");
          await input.resolveSourceRedirect("https://github.com/d");
          return { builderProviderId: "gvisor-builder" };
        }
      }
    }),
    resolveSourceTarget: async () => target
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, false);
  assert.equal(result.errorCode, "N_RP_SOURCE_REDIRECT_LIMIT");
  assert.equal(store.calls.failures, 1);
});

test("native build worker rejects malformed worker identity and incomplete store contracts", () => {
  assert.throws(() => createNativeBuildWorker({ store: fakeStore(), providers: fakeProviders(), workerId: "x" }), /identity is invalid/);
  assert.throws(() => createNativeBuildWorker({ store: {}, providers: fakeProviders() }), /complete fenced build-store contract/);
});


test("native build worker bounds a hanging builder stop and keeps execution gated", async () => {
  const store = fakeStore();
  let timeout;
  let stopCalls = 0;
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build() { timeout(); return new Promise(() => {}); },
        async stop() { stopCalls++; return new Promise(() => {}); }
      }
    }),
    setTimeoutFn(fn, delay) {
      if (delay === 60000) { timeout = fn; return { unref() {} }; }
      return setTimeout(fn, delay);
    },
    clearTimeoutFn(handle) { if (handle && typeof handle === "object" && handle.hasRef) clearTimeout(handle); },
    setIntervalFn() { return { unref() {} }; },
    clearIntervalFn() {},
    builderStopTimeoutMs: 10
  });
  const result = await Promise.race([
    worker.processOnce(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("builder stop deadline was not enforced")), 500))
  ]);
  assert.equal(result.errorCode, "N_RP_BUILD_TIMEOUT");
  assert.equal(stopCalls, 1);
  assert.equal(worker.getRuntimeState().terminationBlocked, true);
  const next = await worker.processOnce();
  assert.equal(next.reason, "N_RP_BUILDER_STOP_PENDING");
  assert.equal(store.calls.claims, 1);
});


test("native build worker rejects unsafe artifact records before persistence", async () => {
  const cases = [
    () => ({ builderProviderId: "gvisor-builder" }),
    () => {
      const value = {
        digest: "sha256:" + "a".repeat(64),
        reference: "registry.local/app@sha256:" + "a".repeat(64),
        builderProviderId: "gvisor-builder",
        provenance: { builderId: "gvisor-builder", sourceRevision: "main-abc123", keyId: "test-key", issuedAt: new Date().toISOString(), signature: "A".repeat(86) }
      };
      Object.defineProperty(value, "reference", { enumerable: true, get() { throw new Error("getter must not execute"); } });
      return value;
    },
    () => {
      const value = {
        digest: "sha256:" + "a".repeat(64),
        reference: "registry.local/app@sha256:" + "a".repeat(64),
        builderProviderId: "gvisor-builder",
        provenance: { builderId: "gvisor-builder", sourceRevision: "main-abc123", keyId: "test-key", issuedAt: new Date().toISOString(), signature: "A".repeat(86) },
        unexpected: true
      };
      return value;
    },
    () => {
      const value = {
        digest: "sha256:" + "a".repeat(64),
        reference: "registry.local/app@sha256:" + "a".repeat(64),
        builderProviderId: "gvisor-builder",
        provenance: { builderId: "gvisor-builder", sourceRevision: "main-abc123", keyId: "test-key", issuedAt: new Date().toISOString(), signature: "A".repeat(86) }
      };
      Object.defineProperty(value, "hidden", { value: "not-allowed", enumerable: false });
      return value;
    }
  ];
  for (let index = 0; index < cases.length; index++) {
    const store = fakeStore({
      async claimNextBuild(workerId, ttl) {
        return {
          id: "build-invalid-artifact-" + index, deployment_id: "deployment-1", leaseToken: "Z".repeat(48),
          source_revision: "main-abc123", spec_snapshot: { runtime: "node" },
          spec_version_snapshot: 3, lease_generation: 2, workerId, ttl
        };
      }
    });
    const worker = createNativeBuildWorker({
      store,
      providers: fakeProviders({
        executionEnabled: true,
        builder: { id: "gvisor-builder", async build() { return cases[index](); }, async stop() { return { terminated: true, reaped: true }; } }
      })
    });
    const result = await worker.processOnce();
    assert.equal(result.succeeded, false);
    assert.equal(result.errorCode, "N_RP_INVALID_BUILDER_RESULT");
    assert.equal(store.calls.records, 0);
    assert.equal(store.calls.failures, 1);
  }
});

test("native build worker freezes validated artifact data before passing it to the store", async () => {
  let received;
  const store = fakeStore({
    async claimNextBuild(workerId, ttl) {
      return {
        id: "build-frozen-artifact", deployment_id: "deployment-1", leaseToken: "Q".repeat(48),
        source_revision: "main-abc123", spec_snapshot: { runtime: "node" },
        spec_version_snapshot: 3, lease_generation: 2, workerId, ttl
      };
    },
    async recordBuildArtifact(_id, artifact) {
      received = artifact;
      return { artifact_digest: artifact.digest };
    }
  });
  const digest = "sha256:" + "b".repeat(64);
  const worker = createNativeBuildWorker({
    store,
    providers: fakeProviders({
      executionEnabled: true,
      builder: {
        id: "gvisor-builder",
        async build() {
          return {
            digest,
            reference: "registry.local/app@" + digest,
            builderProviderId: "gvisor-builder",
            provenance: {
              builderId: "gvisor-builder", sourceRevision: "main-abc123",
              keyId: "test-key", issuedAt: new Date().toISOString(), signature: "A".repeat(86)
            }
          };
        }
      }
    })
  });
  const result = await worker.processOnce();
  assert.equal(result.succeeded, true);
  assert.equal(Object.isFrozen(received), true);
  assert.equal(Object.isFrozen(received.provenance), true);
});
