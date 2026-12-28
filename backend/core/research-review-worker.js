"use strict";

const { dispatchResearchReviewJobs } = require("./research-review-agent-bridge");

const MAX_ATTEMPTS = 3;
const MAX_RESULT_BYTES = 64 * 1024;

/**
 * One-shot durable research review worker.
 *
 * It only runs when the host explicitly enables dispatch and supplies an
 * authenticated trusted runtime. The runtime must be read-only and must
 * enforce idempotency using the stable jobId. This worker never builds,
 * edits, commits, merges, deploys, or executes source artifacts.
 */
function createResearchReviewWorker(options = {}) {
  const repository = options.repository;
  const dispatchReviewJob = options.dispatchReviewJob;
  const workerId = String(options.workerId || "").trim();
  if (!repository || typeof repository.claimNext !== "function" ||
      typeof repository.complete !== "function" || typeof repository.fail !== "function") {
    throw new TypeError("A durable research queue repository is required");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(workerId)) {
    throw new TypeError("workerId must be a valid identifier");
  }

  let running = false;
  let active = false;
  let timer = null;
  let lastRunAt = null;
  let lastOutcome = null;
  let networkFailureCount = 0;
  let circuitOpenUntil = 0;
  let circuitErrorCode = null;
  let lastRecoveryScanAt = 0;
  let lastRecoveryCount = 0;
  let lastHandoffReplayAt = 0;
  let lastHandoffReplayCount = 0;
  const nowMs = typeof options.now === "function" ? options.now : () => Date.now();

  async function processNext() {
    if (options.enabled !== true || options.trustedWorker !== true ||
        typeof dispatchReviewJob !== "function") {
      return Object.freeze({ status: "disabled", claimed: false, dispatched: false });
    }
    const currentTime = nowMs();
    if (circuitOpenUntil > currentTime) {
      return Object.freeze({
        status: "paused", claimed: false, dispatched: false,
        reason: "local_model_network_unavailable",
        circuitOpenUntil: new Date(circuitOpenUntil).toISOString(),
        retryAfterMs: circuitOpenUntil - currentTime,
        errorCode: circuitErrorCode
      });
    }
    let requeuedFailedJobs = 0;
    const recoveryIntervalMs = Math.max(60000, Math.min(30 * 60 * 1000,
      Number(options.recoveryScanIntervalMs) || 5 * 60 * 1000));
    if (typeof repository.requeueTransientFailures === "function" &&
        typeof options.canDispatch === "function" && options.canDispatch() &&
        currentTime - lastRecoveryScanAt >= recoveryIntervalMs) {
      const recovery = await repository.requeueTransientFailures(options.requeueLimit || 100);
      requeuedFailedJobs = Number(recovery?.requeued) || 0;
      lastRecoveryCount = requeuedFailedJobs;
      lastRecoveryScanAt = currentTime;
      if (typeof options.replayBlockedHandoffs === "function") {
        try {
          const replay = await options.replayBlockedHandoffs();
          lastHandoffReplayCount = Number(replay?.taskCreated) || 0;
          lastHandoffReplayAt = currentTime;
        } catch (replayError) {
          logger.warn?.("[RESEARCH_REVIEW] Blocked handoff replay deferred:", String(replayError?.message || replayError).slice(0, 240));
        }
      }
    }
    const claimed = await repository.claimNext(workerId, options.leaseSeconds || 900);
    if (!claimed) return Object.freeze({ status: "idle", claimed: false, dispatched: false });

    try {
      const payload = typeof claimed.payload === "string" ? JSON.parse(claimed.payload) : claimed.payload;
      const plan = await dispatchResearchReviewJobs(
        { schema_version: 1, tasks: [payload] },
        {
          dispatchEnabled: true,
          trustedWorker: true,
          maxConcurrent: options.maxConcurrent || 1,
          minIntervalMs: options.minIntervalMs || 0,
          dispatchReviewJob
        }
      );
      if (!plan.dispatched || plan.dispatchResults.length !== plan.jobCount) {
        throw new Error("Trusted review runtime did not return every specialist result");
      }
      const result = {
        schemaVersion: 1,
        taskId: claimed.task_id,
        completedBy: workerId,
        source: {
          title: String(payload.source_title || "").slice(0, 500),
          url: String(payload.source_url || "").slice(0, 1000),
          summary: String(payload.source_summary || "").slice(0, 4000)
        },
        reviews: plan.jobs.map((job, index) => ({
          jobId: job.jobId,
          reviewRole: job.reviewRole,
          result: plan.dispatchResults[index]
        }))
      };
      const json = JSON.stringify(result);
      if (Buffer.byteLength(json, "utf8") > MAX_RESULT_BYTES) {
        throw new RangeError("Specialist review results exceed 64 KiB");
      }
      let autoBuild = null;
      if (typeof options.onReviewComplete === "function") {
        autoBuild = await options.onReviewComplete(result);
        if (autoBuild && typeof autoBuild === "object") result.autoBuild = autoBuild;
      }
      await repository.complete(claimed.task_id, claimed.lease_token, result);
      networkFailureCount = 0;
      circuitOpenUntil = 0;
      circuitErrorCode = null;
      return Object.freeze({
        status: "completed",
        claimed: true,
        dispatched: true,
        taskId: claimed.task_id,
        reviewCount: plan.jobCount,
        autoBuild,
        requeuedFailedJobs
      });
    } catch (error) {
      const cause = error?.cause || error?.errors?.[0] || null;
      const errorCode = String(cause?.code || error?.code || "").slice(0, 80);
      const rawMessage = String(error?.message || error);
      const safeError = rawMessage === "fetch failed" && errorCode
        ? "Network request failed (" + errorCode + ")"
        : (errorCode ? rawMessage + " (" + errorCode + ")" : rawMessage);
      const failures = [
        ...(Array.isArray(error?.failures) ? error.failures : []),
        ...(Array.isArray(error?.providerFailures) ? error.providerFailures : [])
      ];
      const rateLimitFailure = failures.find(item => Number(item?.status) === 429 || /HTTP 429/i.test(String(item?.message || ""))) ||
        (Number(error?.status) === 429 ? error : null);
      const safeProviderFailures = failures.slice(0, 10).map(item => ({
        provider: String(item?.provider || item?.adapter || "unknown").slice(0, 40),
        code: String(item?.code || "PROVIDER_FAILED").slice(0, 80),
        status: Number.isFinite(Number(item?.status)) ? Number(item.status) : null
      }));
      const providerUnavailable = ["ZERO_COST_PROVIDER_UNAVAILABLE", "AI_PROVIDERS_UNAVAILABLE", "AI_PROVIDER_UNAVAILABLE", "ADAPTER_UNAVAILABLE"].includes(errorCode);
      const attempts = Number(claimed.attempts || 0);
      const retry = Boolean(rateLimitFailure || providerUnavailable) || attempts < MAX_ATTEMPTS;
      let retryDelaySeconds = retry ? Math.min(300, 15 * (2 ** Math.max(0, attempts - 1))) : 0;
      if (rateLimitFailure) {
        const provider = String(rateLimitFailure.provider || "").toLowerCase();
        const defaultDelay = provider === "openrouter" ? 3600 : 120;
        retryDelaySeconds = Math.max(30, Math.min(86400, Number(rateLimitFailure.retryAfterSeconds) || defaultDelay));
        circuitErrorCode = provider ? provider.toUpperCase() + "_RATE_LIMITED" : "PROVIDER_RATE_LIMITED";
        circuitOpenUntil = nowMs() + retryDelaySeconds * 1000;
      } else if (providerUnavailable) {
        retryDelaySeconds = 60;
        circuitErrorCode = errorCode;
        circuitOpenUntil = nowMs() + retryDelaySeconds * 1000;
      } else if (["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "ALL_ADAPTERS_FAILED"].includes(errorCode)) {
        networkFailureCount += 1;
        circuitErrorCode = errorCode;
        const delay = Math.min(15 * 60 * 1000, 60 * 1000 * (2 ** Math.max(0, networkFailureCount - 1)));
        circuitOpenUntil = nowMs() + delay;
      }
      try {
        await repository.fail(claimed.task_id, claimed.lease_token, safeError, {
          retry,
          retryDelaySeconds
        });
      } catch (leaseError) {
        if (leaseError?.code !== "RESEARCH_JOB_LEASE_LOST") throw leaseError;
      }
      return Object.freeze({
        status: rateLimitFailure ? "rate_limited" : providerUnavailable ? "provider_unavailable" : "failed",
        claimed: true,
        dispatched: true,
        taskId: claimed.task_id,
        retryScheduled: retry,
        retryDelaySeconds,
        error: safeError.slice(0, 500),
        circuitOpen: circuitOpenUntil > nowMs(),
        circuitOpenUntil: circuitOpenUntil > nowMs() ? new Date(circuitOpenUntil).toISOString() : null,
        networkFailureCount,
        errorCode: errorCode || null,
        providerFailures: safeProviderFailures
      });
    }
  }

  function start(startOptions = {}) {
    if (running) return;
    if (options.enabled !== true || options.trustedWorker !== true ||
        typeof dispatchReviewJob !== "function") {
      return;
    }
    const pollIntervalMs = Math.max(1000, Math.min(60000,
      Number(startOptions.pollIntervalMs || options.pollIntervalMs) || 5000));
    running = true;
    const tick = async () => {
      if (!running || active) return;
      active = true;
      try {
        lastOutcome = await processNext();
        lastRunAt = new Date().toISOString();
      } catch (error) {
        lastOutcome = { status: "error", error: String(error?.message || error).slice(0, 500) };
        options.logger?.error?.("[RESEARCH_REVIEW_WORKER] Tick failed:", lastOutcome.error);
      } finally {
        active = false;
      }
    };
    timer = setInterval(tick, pollIntervalMs);
    if (typeof timer.unref === "function") timer.unref();
    tick().catch(() => {});
  }

  function stop() {
    running = false;
    if (timer) clearInterval(timer);
    timer = null;
  }

  function getRuntimeState() {
    return Object.freeze({
      running, active, pollIntervalMs: Number(options.pollIntervalMs) || 5000,
      lastRunAt, lastOutcome,
      circuitOpen: circuitOpenUntil > nowMs(),
      circuitOpenUntil: circuitOpenUntil > nowMs() ? new Date(circuitOpenUntil).toISOString() : null,
      networkFailureCount,
      lastRecoveryScanAt: lastRecoveryScanAt ? new Date(lastRecoveryScanAt).toISOString() : null,
      lastRecoveryCount,
      lastHandoffReplayAt: lastHandoffReplayAt ? new Date(lastHandoffReplayAt).toISOString() : null,
      lastHandoffReplayCount,
      mode: "read_only_research_review",
      implementationAuthorized: false,
      productionChangeAllowed: false
    });
  }

  return Object.freeze({ processNext, start, stop, getRuntimeState });
}

module.exports = { createResearchReviewWorker, MAX_ATTEMPTS };
