"use strict";

const { randomUUID } = require("node:crypto");
const { resolvePinnedHttpsTarget, createPinnedHttpsLookup } = require("./n-rendering-power-source-policy");
const { fetchPinnedHttpsSource } = require("./n-rendering-power-source-transport");

function cloneAndFreezeJson(value) {
  const clone = JSON.parse(JSON.stringify(value));
  const freeze = item => {
    if (!item || typeof item !== "object" || Object.isFrozen(item)) return item;
    for (const child of Object.values(item)) freeze(child);
    return Object.freeze(item);
  };
  return freeze(clone);
}

function validateBuilderArtifact(artifact, builderId) {
  const fail = () => { throw Object.assign(new Error("Builder returned an incomplete or unsafe artifact record."), { code: "N_RP_INVALID_BUILDER_RESULT" }); };
  if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) fail();
  const prototype = Object.getPrototypeOf(artifact);
  if (prototype !== Object.prototype && prototype !== null) fail();
  if (Object.getOwnPropertySymbols(artifact).length) fail();
  const keys = Object.getOwnPropertyNames(artifact);
  const allowed = ["digest", "reference", "sbomDigest", "builderProviderId", "provenance"];
  if (keys.some(key => !allowed.includes(key)) ||
      ["digest", "reference", "builderProviderId", "provenance"].some(key => !keys.includes(key))) fail();
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(artifact, key);
    if (!descriptor || !("value" in descriptor)) fail();
  }
  const { digest, reference, sbomDigest, builderProviderId, provenance } = artifact;
  if (typeof digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(digest) ||
      typeof reference !== "string" || reference.length > 1024 ||
      !/^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(reference) ||
      !reference.endsWith("@" + digest) ||
      (sbomDigest !== undefined && sbomDigest !== null && (typeof sbomDigest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(sbomDigest))) ||
      builderProviderId !== builderId || !provenance || typeof provenance !== "object" || Array.isArray(provenance)) fail();
  const provenancePrototype = Object.getPrototypeOf(provenance);
  if (provenancePrototype !== Object.prototype && provenancePrototype !== null) fail();
  const provenanceKeys = Object.getOwnPropertyNames(provenance);
  if (Object.getOwnPropertySymbols(provenance).length ||
      provenanceKeys.length !== 5 ||
      provenanceKeys.some(key => !["builderId", "sourceRevision", "keyId", "issuedAt", "signature"].includes(key))) fail();
  for (const key of provenanceKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(provenance, key);
    if (!descriptor || !("value" in descriptor)) fail();
  }
  if (provenance.builderId !== builderId ||
      typeof provenance.sourceRevision !== "string" ||
      typeof provenance.keyId !== "string" || !/^[A-Za-z0-9._-]{3,80}$/.test(provenance.keyId) ||
      typeof provenance.issuedAt !== "string" || provenance.issuedAt.length > 64 || Number.isNaN(Date.parse(provenance.issuedAt)) ||
      typeof provenance.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(provenance.signature)) fail();
  return cloneAndFreezeJson(artifact);
}

function createNativeBuildWorker({
  store,
  providers,
  workerId = "n-rp-worker-" + randomUUID(),
  enabled = true,
  pollIntervalMs = 5000,
  leaseTtlMs = 60000,
  heartbeatIntervalMs = 15000,
  maxBuildDurationMs = 1800000,
  builderStopTimeoutMs = 30000,
  resolveSourceTarget = resolvePinnedHttpsTarget,
  fetchSourceTransport = fetchPinnedHttpsSource,
  logger = console,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout
} = {}) {
  if (!store || typeof store.claimNextBuild !== "function" ||
      typeof store.heartbeatBuildLease !== "function" ||
      typeof store.recordBuildArtifact !== "function" ||
      typeof store.transitionBuild !== "function") {
    throw new TypeError("Native build worker requires the complete fenced build-store contract.");
  }
  if (!providers || typeof providers.readiness !== "function" ||
      typeof providers.list !== "function" || typeof providers.get !== "function") {
    throw new TypeError("Native build worker requires a native provider registry.");
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(workerId)) throw new TypeError("Native build worker identity is invalid.");
  const active = enabled !== false;
  const pollInterval = Math.max(1000, Math.min(300000, Number(pollIntervalMs) || 5000));
  const leaseTtl = Math.max(15000, Math.min(600000, Number(leaseTtlMs) || 60000));
  const heartbeatInterval = Math.max(1000, Math.min(Math.floor(leaseTtl / 2), Number(heartbeatIntervalMs) || 15000));
  const maxBuildDuration = Math.max(60000, Math.min(7200000, Number(maxBuildDurationMs) || 1800000));
  const builderStopTimeout = Math.max(10, Math.min(120000, Number(builderStopTimeoutMs) || 30000));
  let running = false;
  let stopping = false;
  let timer = null;
  let inFlight = null;
  let activeAbortController = null;
  let activeShutdownRequested = false;
  let builderStopPending = false;
  let activeBuilderStopPromise = null;
  let lastResult = null;
  let lastError = null;
  let lastPollAt = null;

  function getBuilder() {
    const entry = providers.list().find(item => item.kind === "builder");
    return entry ? providers.get("builder", entry.id) : null;
  }

  async function stopBuilderWithBound(builder, context) {
    if (typeof builder.stop !== "function") return false;
    builderStopPending = true;
    const stopPromise = Promise.resolve().then(() => builder.stop(context));
    activeBuilderStopPromise = stopPromise;
    stopPromise.then(result => {
      builderStopPending = !(result?.terminated === true && result?.reaped === true);
      if (activeBuilderStopPromise === stopPromise) activeBuilderStopPromise = null;
    }, () => {
      builderStopPending = true;
      if (activeBuilderStopPromise === stopPromise) activeBuilderStopPromise = null;
    });
    let timeoutHandle;
    const timeoutPromise = new Promise(resolve => {
      timeoutHandle = setTimeoutFn(() => resolve(null), builderStopTimeout);
      if (typeof timeoutHandle?.unref === "function") timeoutHandle.unref();
    });
    try {
      const result = await Promise.race([stopPromise, timeoutPromise]);
      const confirmed = result?.terminated === true && result?.reaped === true;
      if (result === null) {
        // Keep the unresolved stop promise visible. A late confirmed teardown
        // clears the gate; until then no subsequent build may be claimed.
        builderStopPending = true;
        return false;
      }
      builderStopPending = !confirmed;
      return confirmed;
    } catch {
      builderStopPending = true;
      return false;
    } finally {
      if (timeoutHandle) clearTimeoutFn(timeoutHandle);
    }
  }

  async function processOnce() {
    if (!active) return { active: false, processed: false, executionStarted: false, reason: "N_RP_BUILD_WORKER_DISABLED" };
    if (builderStopPending || activeBuilderStopPromise) return { active: true, processed: false, executionStarted: false, blocked: true, reason: "N_RP_BUILDER_STOP_PENDING" };
    if (inFlight) return inFlight;
    inFlight = (async () => {
      lastPollAt = new Date().toISOString();
      const readiness = providers.readiness();
      if (readiness.executionEnabled !== true || readiness.buildReady !== true || store.buildClaimsEnabled !== true) {
        lastError = null;
        lastResult = Object.freeze({
          active: true, processed: false, executionStarted: false,
          blocked: true, reason: readiness.reason || "N_RP_BUILD_EXECUTION_DISABLED",
          checkedAt: lastPollAt
        });
        return lastResult;
      }
      const builder = getBuilder();
      if (!builder || typeof builder.build !== "function") {
        lastResult = Object.freeze({ active: true, processed: false, executionStarted: false, blocked: true, reason: "N_RP_BUILDER_PROVIDER_UNAVAILABLE", checkedAt: lastPollAt });
        return lastResult;
      }
      const claim = await store.claimNextBuild(workerId, leaseTtl);
      if (!claim) {
        lastResult = Object.freeze({ active: true, processed: false, executionStarted: false, blocked: false, reason: "N_RP_BUILD_QUEUE_EMPTY", checkedAt: lastPollAt });
        return lastResult;
      }
      const lease = { workerId, leaseToken: claim.leaseToken };
      if (stopping) {
        try { await store.releaseBuildLease(claim.id, workerId, claim.leaseToken); }
        catch (error) { lastError = String(error?.code || "N_RP_BUILD_LEASE_RELEASE_FAILED").slice(0, 120); }
        lastResult = Object.freeze({ active: true, processed: false, executionStarted: false, blocked: true, reason: "N_RP_BUILD_WORKER_STOPPING", checkedAt: new Date().toISOString() });
        return lastResult;
      }
      const controller = new AbortController();
      activeAbortController = controller;
      activeShutdownRequested = false;
      let heartbeatFailure = null;
      let heartbeatInFlight = false;
      let heartbeatPromise = null;
      let buildTimedOut = false;
      let buildExecutionStarted = false;
      let buildProviderSettled = false;
      let rejectBuildAbort;
      const buildAbortPromise = new Promise((_, reject) => { rejectBuildAbort = reject; });
      const onBuildAbort = () => rejectBuildAbort(controller.signal.reason || Object.assign(new Error("Native build was aborted."), { code: "N_RP_BUILD_ABORTED" }));
      controller.signal.addEventListener("abort", onBuildAbort, { once: true });
      const heartbeatTimer = setIntervalFn(() => {
        if (heartbeatInFlight || heartbeatFailure || controller.signal.aborted) return;
        heartbeatInFlight = true;
        heartbeatPromise = Promise.resolve(store.heartbeatBuildLease(claim.id, workerId, claim.leaseToken))
          .catch(error => {
            heartbeatFailure = error || new Error("Build worker heartbeat failed.");
            controller.abort(heartbeatFailure);
          })
          .finally(() => { heartbeatInFlight = false; heartbeatPromise = null; });
      }, heartbeatInterval);
      if (typeof heartbeatTimer?.unref === "function") heartbeatTimer.unref();
      const buildTimeoutTimer = setTimeoutFn(() => {
        buildTimedOut = true;
        controller.abort(Object.assign(new Error("Native build exceeded its maximum execution time."), { code: "N_RP_BUILD_TIMEOUT" }));
      }, maxBuildDuration);
      if (typeof buildTimeoutTimer?.unref === "function") buildTimeoutTimer.unref();
      try {
        const sourceRepository = typeof claim.spec_snapshot?.repo === "string" ? claim.spec_snapshot.repo : null;
        let sourceTarget = null;
        let sourceLookup = null;
        let redirectCount = 0;
        let allowedSourceHosts = null;
        let allowedRepositoryPath = null;
        const resolveAllowedSourceTarget = async inputUrl => {
          let candidate;
          if (typeof inputUrl !== "string" || inputUrl.includes("\\")) {
            throw Object.assign(new Error("Source URL is invalid."), { code: "N_RP_SOURCE_URL_INVALID" });
          }
          try { candidate = new URL(inputUrl); }
          catch { throw Object.assign(new Error("Source URL is invalid."), { code: "N_RP_SOURCE_URL_INVALID" }); }
          const hostname = candidate.hostname.toLowerCase().replace(/\.$/, "");
          const normalizeRepositoryPath = pathname => {
            // Reject encoded separators and dot bytes before decoding: proxies and
            // origin servers do not always canonicalize these forms identically.
            if (/%(?:2f|5c|2e)/i.test(pathname)) return null;
            let decoded;
            try { decoded = decodeURIComponent(pathname); }
            catch { return null; }
            if (decoded.includes("\\") || /[\u0000-\u001f\u007f]/.test(decoded) ||
                /%(?:2f|5c|2e)/i.test(decoded)) return null;
            const segments = decoded.split("/");
            if (segments.some(segment => segment === "." || segment === "..")) return null;
            return decoded.length > 1 ? decoded.replace(/\/$/, "") : decoded;
          };
          const requestPath = normalizeRepositoryPath(candidate.pathname);
          if (!allowedSourceHosts?.has(hostname)) {
            throw Object.assign(new Error("Source transport host is outside the admitted repository source boundary."), { code: "N_RP_SOURCE_HOST_BLOCKED" });
          }
          if (!allowedRepositoryPath || !requestPath ||
              (requestPath !== allowedRepositoryPath && !requestPath.startsWith(allowedRepositoryPath + "/"))) {
            throw Object.assign(new Error("Source transport path is outside the configured repository boundary."), { code: "N_RP_SOURCE_PATH_BLOCKED" });
          }
          return resolveSourceTarget(inputUrl);
        };
        const resolveSourceRedirect = async redirectUrl => {
          redirectCount += 1;
          if (redirectCount > 3) throw Object.assign(new Error("Source redirect limit exceeded."), { code: "N_RP_SOURCE_REDIRECT_LIMIT" });
          const target = cloneAndFreezeJson(await resolveAllowedSourceTarget(redirectUrl));
          return Object.freeze({ target, lookup: createPinnedHttpsLookup(target) });
        };
        if (sourceRepository) {
          const repositoryUrl = new URL(sourceRepository);
          const repositoryHostname = repositoryUrl.hostname.toLowerCase().replace(/\.$/, "");
          allowedRepositoryPath = (() => {
            const pathname = repositoryUrl.pathname;
            if (/%(?:2f|5c|2e)/i.test(pathname)) return null;
            let decoded;
            try { decoded = decodeURIComponent(pathname); }
            catch { return null; }
            if (decoded.includes("\\") || /[\u0000-\u001f\u007f]/.test(decoded) ||
                /%(?:2f|5c|2e)/i.test(decoded)) return null;
            const segments = decoded.split("/");
            if (segments.some(segment => segment === "." || segment === "..")) return null;
            return (decoded.length > 1 ? decoded.replace(/\/$/, "") : decoded).replace(/\.git$/i, "");
          })();
          if (!allowedRepositoryPath || allowedRepositoryPath === "/") {
            throw Object.assign(new Error("Repository URL must identify a non-root repository path."), { code: "N_RP_SOURCE_URL_INVALID" });
          }
          allowedSourceHosts = new Set([repositoryHostname]);
          if (repositoryHostname === "github.com") allowedSourceHosts.add("codeload.github.com");
          sourceTarget = cloneAndFreezeJson(await resolveAllowedSourceTarget(sourceRepository));
          sourceLookup = createPinnedHttpsLookup(sourceTarget);
        }
        const serviceSpec = { ...(claim.spec_snapshot || {}) };
        delete serviceSpec.repo;
        const immutableServiceSpec = cloneAndFreezeJson(serviceSpec);
        buildExecutionStarted = true;
        const providerBuildPromise = Promise.resolve().then(() => builder.build(Object.freeze({
          buildId: claim.id,
          deploymentId: claim.deployment_id,
          sourceRevision: claim.source_revision,
          serviceSpec: immutableServiceSpec,
          serviceSpecVersion: claim.spec_version_snapshot,
          sourceTarget,
          sourceLookup,
          resolveSourceRedirect,
          fetchSource: sourceRepository ? (url, options = {}) => fetchSourceTransport(url, {
            ...options,
            signal: controller.signal,
            resolveTarget: resolveAllowedSourceTarget
          }) : null,
          leaseGeneration: claim.lease_generation,
          attempt: claim.attempt_count,
          maxAttempts: claim.max_attempts,
          serviceId: claim.service_id,
          deploymentRevision: claim.revision,
          maxBuildDurationMs: maxBuildDuration,
          signal: controller.signal
        })));
        const buildPromise = providerBuildPromise.then(
          artifact => { buildProviderSettled = true; return artifact; },
          error => { buildProviderSettled = true; throw error; }
        );
        // Bound the worker loop, but never assume a Promise race killed the host process.
        // The provider must settle only after its isolated process has been terminated/reaped.
        buildPromise.catch(() => {});
        const artifact = await Promise.race([buildPromise, buildAbortPromise]);
        if (heartbeatPromise) await heartbeatPromise;
        if (heartbeatFailure) throw heartbeatFailure;
        if (buildTimedOut) throw Object.assign(new Error("Native build exceeded its maximum execution time."), { code: "N_RP_BUILD_TIMEOUT" });
        if (controller.signal.aborted) throw Object.assign(new Error("Build execution was aborted after lease loss or worker shutdown."), { code: "N_RP_BUILD_LEASE_LOST" });
        const validatedArtifact = validateBuilderArtifact(artifact, builder.id);
        if (validatedArtifact.provenance.sourceRevision !== claim.source_revision) {
          throw Object.assign(new Error("Builder provenance does not match the queued source revision."), { code: "N_RP_BUILD_PROVENANCE_MISMATCH" });
        }
        const recorded = await store.recordBuildArtifact(claim.id, validatedArtifact, lease);
        lastError = null;
        lastResult = Object.freeze({ active: true, processed: true, executionStarted: true, succeeded: true, buildId: claim.id, artifactDigest: recorded.artifact_digest, checkedAt: new Date().toISOString() });
        return lastResult;
      } catch (error) {
        const code = String(buildTimedOut ? "N_RP_BUILD_TIMEOUT" : error?.code || "N_RP_BUILD_EXECUTION_FAILED").slice(0, 120);
        lastError = code;
        let teardownConfirmed = !buildExecutionStarted || buildProviderSettled;
        if ((buildTimedOut || heartbeatFailure || activeShutdownRequested) && typeof builder.stop === "function") {
          const stopConfirmed = await stopBuilderWithBound(builder, {
            buildId: claim.id,
            deploymentId: claim.deployment_id,
            leaseGeneration: claim.lease_generation,
            reason: buildTimedOut ? "timeout" : heartbeatFailure ? "lease_lost" : "worker_shutdown"
          });
          teardownConfirmed = teardownConfirmed || stopConfirmed;
          if (!stopConfirmed) lastError = "N_RP_BUILDER_STOP_UNCONFIRMED";
        }
        if (activeShutdownRequested) {
          if (teardownConfirmed && typeof store.releaseBuildLease === "function") {
            try {
              await store.releaseBuildLease(claim.id, workerId, claim.leaseToken);
            } catch (releaseError) {
              lastError = String(releaseError?.code || code).slice(0, 120);
            }
          } else if (!teardownConfirmed) {
            builderStopPending = true;
            lastError = "N_RP_BUILD_TEARDOWN_UNCONFIRMED";
          }
        } else if (!heartbeatFailure && teardownConfirmed) {
          try {
            await store.transitionBuild(claim.id, "building", "failed", { errorCode: code, source: "native-build-worker" }, lease);
          } catch (transitionError) {
            lastError = String(transitionError?.code || code).slice(0, 120);
          }
        } else if (!heartbeatFailure && !teardownConfirmed) {
          builderStopPending = true;
          lastError = "N_RP_BUILD_TEARDOWN_UNCONFIRMED";
        }
        lastResult = Object.freeze({ active: true, processed: true, executionStarted: true, succeeded: false, buildId: claim.id, errorCode: code, teardownErrorCode: lastError !== code ? lastError : null, checkedAt: new Date().toISOString() });
        logger.warn?.("[N_RENDERING_POWER] Native build failed:", lastError);
        return lastResult;
      } finally {
        clearIntervalFn(heartbeatTimer);
        clearTimeoutFn(buildTimeoutTimer);
        controller.signal.removeEventListener("abort", onBuildAbort);
        activeAbortController = null;
        activeShutdownRequested = false;
      }
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  function start() {
    if (!active || running) return;
    stopping = false;
    running = true;
    processOnce().catch(error => { lastError = String(error?.code || "N_RP_BUILD_WORKER_POLL_FAILED").slice(0, 120); });
    timer = setIntervalFn(() => { processOnce().catch(error => { lastError = String(error?.code || "N_RP_BUILD_WORKER_POLL_FAILED").slice(0, 120); }); }, pollInterval);
    if (typeof timer?.unref === "function") timer.unref();
  }

  async function stop() {
    stopping = true;
    running = false;
    if (timer) clearIntervalFn(timer);
    timer = null;
    if (activeAbortController && !activeAbortController.signal.aborted) {
      activeShutdownRequested = true;
      activeAbortController.abort(new Error("Native build worker is stopping."));
    }
    const pending = inFlight;
    if (pending) {
      try { await pending; } catch { /* processOnce records its own bounded error state. */ }
    }
    // A provider stop request is bounded inside processOnce. Do not await an
    // unresolved provider promise here; runtime state keeps the teardown gate visible.
    return getRuntimeState();
  }

  function getRuntimeState() {
    return {
      active, running, mode: "execution-gated", workerId, pollIntervalMs: pollInterval,
      leaseTtlMs: leaseTtl, heartbeatIntervalMs: heartbeatInterval, maxBuildDurationMs: maxBuildDuration,
      terminationBlocked: builderStopPending || Boolean(activeBuilderStopPromise),
      lastPollAt, lastError, lastResult,
      executionEnabled: providers.readiness().executionEnabled === true
    };
  }

  return Object.freeze({ start, stop, processOnce, getRuntimeState });
}

module.exports = { createNativeBuildWorker };
