"use strict";

/**
 * Host adapter for executing parallel work plans.
 * It never runs code itself: workerAdapter and verifierAdapter must be trusted
 * host integrations (normally authenticated agents plus the isolated runner).
 */
function createParallelWorkExecutor({ runtime, consentRuntime, workerAdapter, verifierAdapter, grantIdForPart, mergeActorId } = {}) {
  if (!runtime || typeof runtime.getSnapshot !== "function" || typeof runtime.claimReady !== "function") {
    throw new TypeError("A parallel work runtime is required");
  }
  if (!consentRuntime || typeof consentRuntime.authorize !== "function") {
    throw new TypeError("Owner consent runtime is required");
  }
  if (!workerAdapter || typeof workerAdapter.runPart !== "function") {
    throw new TypeError("A trusted worker adapter is required");
  }
  if (!verifierAdapter || typeof verifierAdapter.verifyPart !== "function") {
    throw new TypeError("An independent verifier adapter is required");
  }
  if (typeof grantIdForPart !== "function") throw new TypeError("A per-part consent grant resolver is required");
  if (typeof mergeActorId !== "string" || !mergeActorId.trim()) throw new TypeError("An authenticated merge actor is required");

  async function runPlan(planId, workerIds, taskId = planId) {
    if (typeof taskId !== "string" || !taskId.trim()) throw new TypeError("A collaboration task ID is required for evidence binding");
    if (!Array.isArray(workerIds) || workerIds.length < 1 || workerIds.length > 256) {
      throw new RangeError("workerIds must contain 1..256 worker identifiers");
    }
    if (new Set(workerIds).size !== workerIds.length || workerIds.some(id => typeof id !== "string" || !id.trim())) {
      throw new TypeError("workerIds must be unique non-empty identifiers");
    }
    let snapshot = runtime.getSnapshot(planId);
    if (snapshot.state === "completed") throw new Error("Plan is already completed");
    let progressed = true;
    while (progressed) {
      progressed = false;
      const batch = [];
      for (const workerId of workerIds) {
        const claimed = runtime.claimReady(planId, workerId, 1);
        if (claimed.length) {
          batch.push({ part: claimed[0], workerId });
          progressed = true;
        }
      }
      if (!batch.length) break;
      let results;
      try {
        const settled = await Promise.allSettled(batch.map(async ({ part, workerId }) => {
          const grantId = grantIdForPart(part, workerId, planId);
          const authorization = await consentRuntime.authorize({
            grantId, requesterId: workerId, resource: planId,
            action: "run_authorized_test", scope: "selected_project", targetId: part.partId
          });
          if (authorization.allowed !== true) throw new Error("Owner consent denied for part " + part.partId + ": " + authorization.reason);
          const result = await workerAdapter.runPart({ planId, taskId, part, workerId, authorization });
          if (!result || typeof result !== "object" || !result.output || typeof result.evidenceRef !== "string" ||
              result.grantId !== authorization.grantId) {
            throw new Error("Worker returned an invalid result or mismatched consent grant for part " + part.partId);
          }
          runtime.submitResult(planId, part.partId, workerId, result.output, result.evidenceRef);
          const review = await verifierAdapter.verifyPart({
            planId, taskId, part, workerId, output: result.output,
            evidenceRef: result.evidenceRef, grantId:result.grantId
          });
          if (!review || typeof review.accepted !== "boolean" || typeof review.verifierId !== "string") {
            throw new Error("Independent verifier returned an invalid decision for part " + part.partId);
          }
          runtime.verifyResult(planId, part.partId, review.verifierId, review.accepted, review.reason || "Independent review");
          if (!review.accepted) throw new Error("Independent review rejected part " + part.partId);
          return { partId: part.partId, workerId, evidenceRef: result.evidenceRef, verifierId: review.verifierId };
        }));
        const failed = settled.find((item) => item.status === "rejected");
        if (failed) throw failed.reason;
        results = settled.map((item) => item.value);
      } catch (error) {
        runtime.cancel(planId, mergeActorId, "Parallel execution stopped: " + String(error?.message || error).slice(0, 400));
        throw error;
      }
      if (results.length) progressed = true;
    }
    snapshot = runtime.getSnapshot(planId);
    if (snapshot.state !== "review") {
      throw new Error("Plan is not merge-ready; remaining parts may be blocked or failed");
    }
    return runtime.merge(planId, mergeActorId);
  }

  return Object.freeze({ runPlan });
}
module.exports = { createParallelWorkExecutor };
