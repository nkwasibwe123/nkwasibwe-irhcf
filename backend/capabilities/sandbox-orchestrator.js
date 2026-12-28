"use strict";

const crypto = require("node:crypto");
const { validateFiles, buildSandbox, cleanupSandbox } = require("./sandbox");
const { isSandboxExecutionEnabled, runIsolatedCommand } = require("./sandbox-runner");

const PROFILES = Object.freeze({
  static_validation: Object.freeze({
    id: "static_validation",
    description: "Path, size and JavaScript syntax validation only; no candidate program or tests are executed.",
    mode: "static",
    command: null,
    maxTimeoutMs: 15000
  }),
  node_tests: Object.freeze({
    id: "node_tests",
    description: "Node.js test execution through an attested isolated runner only.",
    mode: "isolated",
    command: "node --test",
    maxTimeoutMs: 120000
  }),
  python_tests: Object.freeze({
    id: "python_tests",
    description: "Python unittest execution through an attested isolated runner only.",
    mode: "isolated",
    command: "python -m unittest",
    maxTimeoutMs: 120000
  })
});

function boundedInteger(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.trunc(number))) : fallback;
}

function createSandboxOrchestrator({
  env = process.env,
  isolatedRunner = runIsolatedCommand,
  staticBuilder = buildSandbox,
  staticCleaner = cleanupSandbox,
  maxConcurrentJobs = 1,
  maxQueuedJobs = 4,
  now = Date.now
} = {}) {
  const concurrency = boundedInteger(maxConcurrentJobs, 1, 1, 4);
  const queueLimit = boundedInteger(maxQueuedJobs, 4, 0, 20);
  let active = 0;

  const waiters = [];

  function makeRelease() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
      while (active < concurrency && waiters.length) {
        const waiter = waiters.shift();
        if (waiter.signal) waiter.signal.removeEventListener("abort", waiter.onAbort);
        if (waiter.signal?.aborted) {
          waiter.reject(Object.assign(new Error("Sandbox job cancelled while queued."), { code: "SANDBOX_JOB_CANCELLED" }));
          continue;
        }
        active += 1;
        waiter.resolve(makeRelease());
      }
    };
  }

  async function acquire(signal) {
    if (signal?.aborted) {
      throw Object.assign(new Error("Sandbox job cancelled before admission."), { code: "SANDBOX_JOB_CANCELLED" });
    }
    if (active < concurrency && waiters.length === 0) {
      active += 1;
      return makeRelease();
    }
    if (waiters.length >= queueLimit) {
      throw Object.assign(new Error("Sandbox capacity is full; retry after an active job completes."), { code: "SANDBOX_CAPACITY_FULL" });
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal, onAbort: null };
      waiter.onAbort = () => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        if (signal) signal.removeEventListener("abort", waiter.onAbort);
        reject(Object.assign(new Error("Sandbox job cancelled while queued."), { code: "SANDBOX_JOB_CANCELLED" }));
      };
      waiters.push(waiter);
      if (signal) signal.addEventListener("abort", waiter.onAbort, { once: true });
      if (signal?.aborted) waiter.onAbort();
    });
  }

  async function run({ profile: profileId = "static_validation", files, entry = null, timeoutMs = 30000, signal = null } = {}) {
    const startedAt = now();
    const jobId = crypto.randomUUID();
    const profile = PROFILES[profileId];
    if (!profile) return { jobId, status: "rejected", code: "SANDBOX_PROFILE_UNKNOWN", reason: "Requested sandbox profile is not registered.", sandboxExecuted: false, testsExecuted: false };
    try {
      validateFiles(files, entry);
    } catch (error) {
      return { jobId, profile: profileId, status: "rejected", code: "SANDBOX_INPUT_INVALID", reason: String(error.message || error).slice(0, 300), sandboxExecuted: false, testsExecuted: false };
    }
    const boundedTimeout = boundedInteger(timeoutMs, 30000, 1000, profile.maxTimeoutMs);
    if (profile.mode === "isolated" && !isSandboxExecutionEnabled(env)) {
      return {
        jobId, profile: profileId, status: "blocked", code: "SANDBOX_ZERO_SPEND_DISABLED",
        reason: "Candidate execution is disabled: both explicit execution enablement and verified zero-cost authorization are required.",
        sandboxAttempted: false, sandboxExecuted: false, testsExecuted: false,
        isolation: "unavailable", durationMs: Math.max(0, now() - startedAt)
      };
    }
    if (profile.mode === "isolated" && typeof isolatedRunner !== "function") {
      return { jobId, profile: profileId, status: "blocked", code: "SANDBOX_RUNNER_UNAVAILABLE", reason: "No isolated execution adapter is configured.", sandboxAttempted: false, sandboxExecuted: false, testsExecuted: false };
    }

    let release;
    let workspace;
    let runnerInvoked = false;
    try {
      release = await acquire(signal);
      if (signal?.aborted) throw Object.assign(new Error("Sandbox job cancelled before execution."), { code: "SANDBOX_JOB_CANCELLED" });
      if (profile.mode === "static") {
        workspace = await staticBuilder({ files, entry });
        const syntaxChecked = Array.isArray(workspace.syntaxChecked) ? workspace.syntaxChecked : [];
        return {
          jobId, profile: profileId, status: "static_checks_passed",
          reason: "Input policy and JavaScript syntax checks passed. No candidate program or test suite was executed.",
          staticChecksExecuted: true, syntaxChecked,
          sandboxAttempted: false, sandboxExecuted: false, testsExecuted: false,
          isolation: "host_static_validation", promotion: "NOT_APPROVED",
          sourceFileCount: files.length, durationMs: Math.max(0, now() - startedAt)
        };
      }

      runnerInvoked = true;
      const result = await isolatedRunner({ files, command: profile.command, entry, timeoutMs: boundedTimeout, signal });
      const attested = result?.verification?.attestationVerifiedByClient === true &&
        result?.verification?.attestationProtocol === "hmac-sha256-v1" &&
        ["microvm", "hardened_container"].includes(result?.isolation) &&
        typeof result?.runnerId === "string" && result.runnerId.trim().length > 0;
      const passed = result?.passed === true && result?.exitCode === 0 && result?.timedOut !== true && attested;
      return {
        jobId, profile: profileId, status: passed ? "passed" : "failed_or_untrusted",
        reason: passed ? "The isolated command passed and its runner attestation was verified." : "The isolated command failed or its evidence did not meet verification requirements.",
        staticChecksExecuted: false, sandboxAttempted: true, sandboxExecuted: true,
        testsExecuted: true, isolation: attested ? result.isolation : "unverified",
        runnerId: attested ? result.runnerId : null,
        exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null,
        timedOut: result?.timedOut === true, attestationVerified: attested,
        stdout: attested ? String(result.stdout || "").slice(0, 5000) : "",
        stderr: attested ? String(result.stderr || "").slice(0, 5000) : "",
        promotion: "NOT_APPROVED", durationMs: Math.max(0, now() - startedAt)
      };
    } catch (error) {
      const cancelled = error?.code === "SANDBOX_JOB_CANCELLED" || signal?.aborted;
      return {
        jobId, profile: profileId, status: cancelled ? "cancelled" : "blocked",
        code: error?.code || "SANDBOX_JOB_FAILED",
        reason: String(error?.message || "Sandbox job could not be completed.").slice(0, 500),
        sandboxAttempted: runnerInvoked,
        sandboxExecuted: runnerInvoked ? null : false,
        testsExecuted: runnerInvoked ? null : false,
        executionOutcome: runnerInvoked ? "unknown_after_runner_request" : "not_started",
        promotion: "NOT_APPROVED", durationMs: Math.max(0, now() - startedAt)
      };
    } finally {
      if (workspace?.root) {
        try { await staticCleaner(workspace.root); }
        catch { /* Cleanup failure must not convert validation into a passing execution claim. */ }
      }
      if (release) release();
    }
  }

  return {
    run,
    status() {
      return {
        profiles: Object.keys(PROFILES),
        activeJobs: active,
        queuedJobs: waiters.length,
        maxConcurrentJobs: concurrency,
        maxQueuedJobs: queueLimit,
        isolatedExecutionAuthorized: isSandboxExecutionEnabled(env),
        executionPolicy: "fail_closed_zero_spend",
        productionPromotion: "human_review_required"
      };
    }
  };
}

module.exports = { PROFILES, createSandboxOrchestrator };
