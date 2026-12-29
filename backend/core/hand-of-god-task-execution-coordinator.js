"use strict";

const { createDurableParallelWorkExecutor } = require("./hand-of-god-durable-parallel-executor");

/**
 * Composes the bounded parallel executor with PostgreSQL consent, sandbox
 * evidence, and the owner-managed independent-verifier registry.
 *
 * All adapters are injected by trusted server startup code. This module never
 * turns user prompts into shell commands and does not create a runner.
 */
function createTaskExecutionCoordinator(options = {}) {
  const {
    runtime,
    consentRepository,
    workerAdapter,
    evidenceRepository,
    verifierRegistry,
    grantIdForPart,
    workerForPart,
    getOwnerActorId,
    getVerifierPrincipalId,
    getTaskCreatorPrincipalId,
    reviewSandboxResult
  } = options;

  if (!runtime || typeof runtime.getSnapshot !== "function") {
    throw new TypeError("A durable or in-memory parallel plan runtime is required");
  }
  if (!consentRepository || typeof consentRepository.authorize !== "function") {
    throw new TypeError("PostgreSQL owner-consent authorization is required");
  }
  if (!workerAdapter || typeof workerAdapter.runPart !== "function") {
    throw new TypeError("A trusted workforce/sandbox worker adapter is required");
  }
  if (!evidenceRepository || typeof evidenceRepository.verifyTaskEvidence !== "function") {
    throw new TypeError("A durable execution-evidence repository is required");
  }
  if (!verifierRegistry || typeof verifierRegistry.isAuthorizedVerifier !== "function") {
    throw new TypeError("An owner-managed independent-verifier registry is required");
  }
  if (typeof getVerifierPrincipalId !== "function" ||
      typeof getTaskCreatorPrincipalId !== "function" ||
      typeof getOwnerActorId !== "function" ||
      typeof reviewSandboxResult !== "function" ||
      typeof workerForPart !== "function") {
    throw new TypeError("Trusted owner, verifier, task-creator and specialist-worker resolvers plus an independent result-review adapter are required");
  }

  const consentRuntime = Object.freeze({
    authorize: input => consentRepository.authorize(input)
  });

  const verifierAdapter = Object.freeze({
    async verifyPart(input = {}) {
      const verifierId = await getVerifierPrincipalId({ planId:input.planId, taskId:input.taskId, workerId:input.workerId, evidenceRef:input.evidenceRef });
      if (typeof verifierId !== "string" || !/^[1-9][0-9]{0,9}$/.test(verifierId)) {
        throw new Error("An authenticated independent verifier session is required");
      }
      const taskCreatorId = await getTaskCreatorPrincipalId(input.taskId);
      const evidence = await evidenceRepository.verifyTaskEvidence({
        taskId: input.taskId,
        assigneeId: input.workerId,
        partId:input.part.partId,
        verifierId,
        taskCreatorId,
        evidenceRef: input.evidenceRef,
        grantId:input.grantId,
        isIndependentVerifier: details => verifierRegistry.isAuthorizedVerifier(details)
      });
      if (!evidence || evidence.verified !== true || evidence.verifierId !== verifierId) {
        throw new Error("Durable execution evidence did not pass independent verification");
      }
      const decision = await reviewSandboxResult({
        planId:input.planId,taskId:input.taskId,part:input.part,workerId:input.workerId,
        output:input.output,evidence,verifierId
      });
      if (!decision || typeof decision.accepted !== "boolean") {
        throw new Error("Independent result reviewer returned no explicit accept/reject decision");
      }
      return {
        accepted: decision.accepted,
        verifierId,
        reason: String(decision.reason || "Independent result review").slice(0,400)
      };
    }
  });

  async function runPlan(planId, workerIds, taskId) {
    const ownerId = await getOwnerActorId();
    if (typeof ownerId !== "string" || !ownerId.trim()) {
      throw new Error("Authenticated platform-owner identity is required for plan merge");
    }
    const executor = createDurableParallelWorkExecutor({
      runtime,
      consentRuntime,
      workerAdapter,
      verifierAdapter,
      grantIdForPart,
      workerForPart,
      mergeActorId: ownerId
    });
    return executor.runPlan(planId, workerIds, taskId);
  }

  return Object.freeze({ runPlan });
}

module.exports = { createTaskExecutionCoordinator };
