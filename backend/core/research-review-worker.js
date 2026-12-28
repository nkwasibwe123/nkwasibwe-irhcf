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

  async function processNext() {
    if (options.enabled !== true || options.trustedWorker !== true ||
        typeof dispatchReviewJob !== "function") {
      return Object.freeze({ status: "disabled", claimed: false, dispatched: false });
    }
    const claimed = await repository.claimNext(workerId, options.leaseSeconds || 180);
    if (!claimed) return Object.freeze({ status: "idle", claimed: false, dispatched: false });

    try {
      const payload = typeof claimed.payload === "string" ? JSON.parse(claimed.payload) : claimed.payload;
      const plan = await dispatchResearchReviewJobs(
        { schema_version: 1, tasks: [payload] },
        {
          dispatchEnabled: true,
          trustedWorker: true,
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
      await repository.complete(claimed.task_id, claimed.lease_token, result);
      return Object.freeze({
        status: "completed",
        claimed: true,
        dispatched: true,
        taskId: claimed.task_id,
        reviewCount: plan.jobCount
      });
    } catch (error) {
      const retry = Number(claimed.attempts || 0) < MAX_ATTEMPTS;
      try {
        await repository.fail(claimed.task_id, claimed.lease_token, error, {
          retry,
          retryDelaySeconds: retry ? Math.min(300, 15 * (2 ** Math.max(0, Number(claimed.attempts || 1) - 1))) : 0
        });
      } catch (leaseError) {
        if (leaseError?.code !== "RESEARCH_JOB_LEASE_LOST") throw leaseError;
      }
      return Object.freeze({
        status: "failed",
        claimed: true,
        dispatched: true,
        taskId: claimed.task_id,
        retryScheduled: retry,
        error: String(error?.message || error).slice(0, 500)
      });
    }
  }

  return Object.freeze({ processNext });
}

module.exports = { createResearchReviewWorker, MAX_ATTEMPTS };
