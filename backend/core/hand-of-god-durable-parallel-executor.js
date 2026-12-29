"use strict";

/**
 * Async executor for createDurableParallelPlan().
 *
 * The in-memory parallel executor intentionally uses synchronous runtime calls.
 * Durable runtime facades serialize and persist each mutation asynchronously, so
 * they require this adapter rather than being passed to the synchronous executor.
 * All claims, submissions, verification decisions, cancellation and merge are
 * awaited; the durable facade commits each mutation before it resolves.
 */
function createDurableParallelWorkExecutor({
  runtime, consentRuntime, workerAdapter, verifierAdapter,
  grantIdForPart, workerForPart, mergeActorId
} = {}) {
  if (!runtime || typeof runtime.getSnapshot !== "function" ||
      typeof runtime.claimReady !== "function" || typeof runtime.submitResult !== "function" ||
      typeof runtime.verifyResult !== "function" || typeof runtime.merge !== "function" ||
      typeof runtime.cancel !== "function") {
    throw new TypeError("An initialized durable parallel-plan facade is required");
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
  if (typeof workerForPart !== "function") throw new TypeError("A trusted part-to-worker resolver is required");
  if (typeof mergeActorId !== "string" || !mergeActorId.trim()) throw new TypeError("An authenticated merge actor is required");

  async function runPlan(planId, workerIds, taskId = planId) {
    if (typeof planId !== "string" || !planId.trim()) throw new TypeError("planId is required");
    if (typeof taskId !== "string" || !taskId.trim()) throw new TypeError("A collaboration task ID is required for evidence binding");
    if (!Array.isArray(workerIds) || workerIds.length < 1 || workerIds.length > 256) {
      throw new RangeError("workerIds must contain 1..256 worker identifiers");
    }
    if (new Set(workerIds).size !== workerIds.length || workerIds.some(id => typeof id !== "string" || !id.trim())) {
      throw new TypeError("workerIds must be unique non-empty identifiers");
    }

    let snapshot = await runtime.getSnapshot(planId);
    if (snapshot.state === "completed") throw new Error("Plan is already completed");
    let progressed = true;
    while (progressed) {
      progressed = false;
      const batch = [];
      // Resolve specialist fit from the durable snapshot before claiming. The
      // underlying claimReady API claims the first ready part, so each durable
      // claim is committed in plan order and paired with its selected worker.
      snapshot = await runtime.getSnapshot(planId);
      const readyParts = snapshot.parts.filter(part => part.state === "ready");
      const assignments = [];
      for (const part of readyParts) {
        const workerId = await workerForPart(part, workerIds, planId, assignments);
        if (typeof workerId !== "string" || !workerIds.includes(workerId)) {
          throw new Error("No eligible worker was selected for part " + part.partId);
        }
        assignments.push({ expectedPart: part, workerId });
      }
      for (const { expectedPart, workerId } of assignments) {
        const claimed = await runtime.claimReady(planId, workerId, 1);
        if (!claimed.length) break;
        if (claimed[0].partId !== expectedPart.partId) {
          throw new Error("Durable plan readiness changed during worker assignment");
        }
        batch.push({ part: claimed[0], workerId });
        progressed = true;
      }
      if (!batch.length) break;

      const settled = await Promise.allSettled(batch.map(async ({ part, workerId }) => {
        const grantId = await grantIdForPart(part, workerId, planId);
        const authorization = await consentRuntime.authorize({
          grantId, requesterId: workerId, resource: planId,
          action: "run_authorized_test", scope: "selected_project", targetId: part.partId
        });
        if (!authorization || authorization.allowed !== true || authorization.grantId !== grantId) {
          throw new Error("Owner consent denied for part " + part.partId + ": " + String(authorization?.reason || "invalid_grant"));
        }
        const result = await workerAdapter.runPart({ planId, taskId, part, workerId, authorization });
        if (!result || typeof result !== "object" || !result.output ||
            typeof result.evidenceRef !== "string" || !result.evidenceRef.trim() ||
            result.grantId !== authorization.grantId) {
          throw new Error("Worker returned invalid output, evidence, or consent binding for part " + part.partId);
        }
        await runtime.submitResult(planId, part.partId, workerId, result.output, result.evidenceRef);
        const review = await verifierAdapter.verifyPart({
          planId, taskId, part, workerId, output: result.output,
          evidenceRef: result.evidenceRef, grantId: result.grantId
        });
        if (!review || typeof review.accepted !== "boolean" ||
            typeof review.verifierId !== "string" || !review.verifierId.trim()) {
          throw new Error("Independent verifier returned an invalid decision for part " + part.partId);
        }
        if (review.verifierId === workerId) throw new Error("Worker cannot independently verify its own result");
        await runtime.verifyResult(planId, part.partId, review.verifierId, review.accepted,
          String(review.reason || "Independent review").slice(0, 1000));
        if (!review.accepted) throw new Error("Independent review rejected part " + part.partId);
        return { partId: part.partId, workerId, evidenceRef: result.evidenceRef, verifierId: review.verifierId };
      }));

      const failed = settled.find(item => item.status === "rejected");
      if (failed) {
        try {
          await runtime.cancel(planId, mergeActorId,
            "Durable parallel execution stopped: " + String(failed.reason?.message || failed.reason).slice(0, 400));
        } catch (cancelError) {
          const error = new Error("Parallel execution failed and durable cancellation could not be committed");
          error.cause = failed.reason;
          error.cancelError = cancelError;
          throw error;
        }
        throw failed.reason;
      }
      progressed = settled.length > 0;
    }

    snapshot = await runtime.getSnapshot(planId);
    if (snapshot.state !== "review") {
      throw new Error("Plan is not merge-ready; remaining parts may be blocked or failed");
    }
    return runtime.merge(planId, mergeActorId);
  }

  return Object.freeze({ runPlan });
}

module.exports = { createDurableParallelWorkExecutor };
