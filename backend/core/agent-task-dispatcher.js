"use strict";

/**
 * Durable, policy-aware bridge between the specialist workforce catalog and
 * the PostgreSQL TaskEngine. It plans assignments; it does not execute agents.
 */
const crypto = require("node:crypto");

const DEFAULT_LIMITS = Object.freeze({ maxSteps: 12, maxTaskChars: 100000, maxMetadataBytes: 50000 });

function safeJson(value, maxBytes) {
  let encoded;
  try { encoded = JSON.stringify(value ?? {}); }
  catch { throw new TypeError("Dispatch metadata must be JSON serializable."); }
  if (Buffer.byteLength(encoded, "utf8") > maxBytes) throw new RangeError("Dispatch metadata exceeds the configured limit.");
  return JSON.parse(encoded);
}

function normalizeSteps(steps, workforce, limits = DEFAULT_LIMITS) {
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > limits.maxSteps) {
    throw new RangeError("Dispatch must contain 1 to " + limits.maxSteps + " specialist steps.");
  }
  const seen = new Set();
  return steps.map((step, index) => {
    if (!step || typeof step !== "object") throw new TypeError("Invalid specialist step at index " + index);
    const agentId = String(step.agentId || "").trim();
    const goal = String(step.goal || "").trim();
    const capabilities = [...new Set((Array.isArray(step.capabilities) ? step.capabilities : []).map(x => String(x).trim().toLowerCase()))];
    if (!agentId || agentId.length > 120 || !goal || goal.length > 4000 || !capabilities.length || capabilities.length > 20) {
      throw new Error("Specialist step " + index + " is incomplete or exceeds limits.");
    }
    if (seen.has(agentId)) throw new Error("A specialist may appear only once in a dispatch plan.");
    seen.add(agentId);
    const agent = workforce.getAgent(agentId);
    if (!agent || !["available", "assigned"].includes(agent.state) || agent.activeAssignments >= agent.capacity) {
      throw new Error("Specialist is missing, unavailable, or at capacity: " + agentId);
    }
    const missing = capabilities.filter(capability => !agent.capabilities.includes(capability));
    if (missing.length) {
      const error = new Error("Specialist lacks required capabilities: " + agentId);
      error.code = "AGENT_CAPABILITY_MISMATCH";
      error.missingCapabilities = missing;
      throw error;
    }
    return Object.freeze({
      order: index + 1,
      agentId,
      roleId: agent.roleId,
      departmentId: agent.departmentId,
      capabilities,
      goal
    });
  });
}

function createAgentTaskDispatcher({ taskEngine, workforce, policy = async () => ({ allowed: true }), audit = async () => {}, limits = {} } = {}) {
  if (!taskEngine || typeof taskEngine.createTask !== "function") throw new TypeError("Persistent TaskEngine is required.");
  if (!workforce || typeof workforce.getAgent !== "function") throw new TypeError("Workforce registry is required.");
  if (typeof policy !== "function" || typeof audit !== "function") throw new TypeError("Policy and audit adapters must be functions.");
  const effective = { ...DEFAULT_LIMITS, ...limits };

  async function dispatch({ userId, task, steps, sessionId = null, priority = 1, metadata = {} } = {}) {
    if (!userId) throw new Error("Verified authenticated user is required.");
    const request = String(task ?? "").trim();
    if (!request || request.length > effective.maxTaskChars || request.includes("\u0000")) throw new Error("Task is empty, too long, or invalid.");
    const safeMetadata = safeJson(metadata, effective.maxMetadataBytes);
    const decision = await policy({ userId, action: "dispatch_specialist_task", task: request, stepCount: Array.isArray(steps) ? steps.length : 0 });
    if (decision?.allowed !== true) {
      await audit({ event: "specialist_dispatch_rejected", userId, reason: String(decision?.reason || "policy_denied").slice(0, 400) });
      const error = new Error("Specialist dispatch denied by policy.");
      error.code = "AGENT_DISPATCH_POLICY_DENIED";
      throw error;
    }
    // Validate the entire team before writing anything to the durable queue.
    const plan = normalizeSteps(steps, workforce, effective);
    const dispatchId = crypto.randomUUID();
    const created = await taskEngine.createTask({
      userId,
      task: request,
      sessionId,
      priority,
      metadata: {
        ...safeMetadata,
        specialistDispatch: {
          version: 1,
          dispatchId,
          state: "planned",
          steps: plan,
          executionEnabled: false
        }
      }
    });
    await audit({
      event: "specialist_dispatch_persisted",
      userId,
      taskId: created?.id ?? null,
      dispatchId,
      specialistCount: plan.length
    });
    return { task: created, dispatchId, plan, executionEnabled: false };
  }

  return Object.freeze({ dispatch });
}

module.exports = { DEFAULT_LIMITS, normalizeSteps, createAgentTaskDispatcher };
