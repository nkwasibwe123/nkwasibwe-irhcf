"use strict";

/**
 * Bridges registered HAND OF GOD specialists to the parallel executor.
 * The host still supplies the actual worker runner; this adapter only checks
 * role/capability fit and reserves/releases workforce capacity around a run.
 */
function createWorkforceWorkerAdapter({ workforceRegistry, workerAdapter } = {}) {
  if (!workforceRegistry || typeof workforceRegistry.getAgent !== "function" ||
      typeof workforceRegistry.assignTask !== "function" ||
      typeof workforceRegistry.releaseTask !== "function") {
    throw new TypeError("A valid HAND OF GOD workforce registry is required");
  }
  if (!workerAdapter || typeof workerAdapter.runPart !== "function") {
    throw new TypeError("A trusted underlying worker adapter is required");
  }
  let assignmentSequence = 0;

  async function runPart(input = {}) {
    const { planId, part, workerId } = input;
    if (!part || typeof part !== "object") throw new TypeError("A planned work part is required");
    if (typeof planId !== "string" || !planId.trim()) throw new TypeError("planId is required");
    if (typeof workerId !== "string" || !workerId.trim()) throw new TypeError("workerId is required");
    if (typeof part.departmentId !== "string" || !part.departmentId.trim()) {
      throw new Error("Work part must declare its required department before workforce dispatch");
    }
    if (!Array.isArray(part.requiredCapabilities) || part.requiredCapabilities.length < 1) {
      throw new Error("Work part must declare required capabilities before workforce dispatch");
    }
    const agent = workforceRegistry.getAgent(workerId);
    if (!agent) throw new Error("Assigned worker is not a registered HAND OF GOD specialist");
    if (agent.departmentId !== part.departmentId) {
      throw new Error("Registered specialist belongs to a different department");
    }
    const missing = part.requiredCapabilities.filter((capability) => !agent.capabilities.includes(capability));
    if (missing.length) throw new Error("Registered specialist lacks required capabilities: " + missing.join(", "));
    assignmentSequence += 1;
    const taskId = "hogpart-" + assignmentSequence;
    workforceRegistry.assignTask({
      taskId,
      agentId: workerId,
      departmentId: part.departmentId,
      capabilities: part.requiredCapabilities
    });
    try {
      return await workerAdapter.runPart(input);
    } finally {
      workforceRegistry.releaseTask(taskId);
    }
  }

  return Object.freeze({ runPart });
}

module.exports = { createWorkforceWorkerAdapter };
