"use strict";

const crypto = require("node:crypto");

const DEFAULT_LIMITS = Object.freeze({
  taskChars: 100000,
  metadataBytes: 50000,
  maxAgents: 12,
  maxArtifacts: 40
});

const SENSITIVE_ACTIONS = new Set([
  "deploy_production", "change_owner", "rotate_credentials", "change_billing",
  "publish_public", "delete_data", "grant_admin", "modify_security_policy"
]);

function boundedJson(value, maxBytes) {
  let encoded;
  try { encoded = JSON.stringify(value ?? null); }
  catch { throw new TypeError("Orchestration metadata must be JSON serializable."); }
  if (Buffer.byteLength(encoded, "utf8") > maxBytes) {
    throw new RangeError("Orchestration metadata exceeds the configured size limit.");
  }
  return JSON.parse(encoded);
}

function normalizePlan(plan, limits = DEFAULT_LIMITS) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    throw new TypeError("Planner must return a structured plan.");
  }
  const steps = Array.isArray(plan.steps) ? plan.steps : [];
  if (!steps.length || steps.length > limits.maxAgents) {
    throw new Error("Plan must contain between 1 and " + limits.maxAgents + " bounded steps.");
  }
  const normalized = steps.map((step, index) => {
    if (!step || typeof step !== "object") throw new TypeError("Invalid plan step at index " + index);
    const agent = String(step.agent || "general").trim().toLowerCase();
    const goal = String(step.goal || "").trim();
    if (!/^[a-z][a-z0-9_-]{1,47}$/.test(agent) || !goal || goal.length > 4000) {
      throw new Error("Plan step " + index + " has an invalid agent or goal.");
    }
    const action = String(step.action || "research").trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{1,63}$/.test(action)) throw new Error("Invalid action in plan step " + index);
    return { id: String(step.id || "step-" + (index + 1)).slice(0, 64), agent, action, goal };
  });
  const actions = normalized.map(step => step.action);
  const sensitive = actions.filter(action => SENSITIVE_ACTIONS.has(action));
  return {
    version: 1,
    summary: String(plan.summary || "Bounded multi-agent task").slice(0, 1000),
    steps: normalized,
    sensitiveActions: [...new Set(sensitive)],
    approvalRequired: sensitive.length > 0
  };
}

function createAgentOrchestrationFacade({
  taskEngine,
  planner,
  policy = async () => ({ allowed: true }),
  audit = async () => {},
  limits = {}
} = {}) {
  if (!taskEngine || typeof taskEngine.createTask !== "function" || typeof taskEngine.getTask !== "function") {
    throw new TypeError("A persistent TaskEngine with createTask and getTask is required.");
  }
  if (typeof planner !== "function" || typeof policy !== "function" || typeof audit !== "function") {
    throw new TypeError("Planner, policy and audit adapters must be functions.");
  }
  const effectiveLimits = { ...DEFAULT_LIMITS, ...limits };

  async function submit({ userId, task, sessionId = null, priority = 1, metadata = {} } = {}) {
    if (!userId) throw new Error("Verified authenticated user is required.");
    const request = String(task ?? "").trim();
    if (!request || request.length > effectiveLimits.taskChars || request.includes("\u0000")) {
      throw new Error("Task is empty, too long, or contains invalid characters.");
    }
    const safeMetadata = boundedJson(metadata, effectiveLimits.metadataBytes);
    const decision = await policy({ userId, action: "submit_agent_task", task: request });
    if (decision?.allowed !== true) {
      await audit({ event: "agent_task_rejected", userId, reason: String(decision?.reason || "policy_denied").slice(0, 500) });
      const error = new Error("Task rejected by orchestration policy.");
      error.code = "ORCHESTRATION_POLICY_DENIED";
      throw error;
    }
    const rawPlan = await planner({ userId, task: request, metadata: safeMetadata });
    const plan = normalizePlan(rawPlan, effectiveLimits);
    if (plan.approvalRequired) {
      await audit({ event: "agent_task_approval_required", userId, actions: plan.sensitiveActions });
      const error = new Error("Sensitive actions require a separate explicit approval workflow.");
      error.code = "ORCHESTRATION_APPROVAL_REQUIRED";
      error.actions = plan.sensitiveActions;
      throw error;
    }
    const taskIdempotencyKey = crypto.createHash("sha256")
      .update(String(userId) + "\\0" + request + "\\0" + JSON.stringify(plan))
      .digest("hex");
    const created = await taskEngine.createTask({
      userId, task: request, sessionId, priority,
      metadata: {
        ...safeMetadata,
        orchestration: {
          version: plan.version,
          summary: plan.summary,
          steps: plan.steps,
          idempotencyFingerprint: taskIdempotencyKey,
          approvalRequired: false
        }
      }
    });
    await audit({
      event: "agent_task_submitted",
      userId,
      taskId: created?.id ?? created?.task?.id ?? null,
      planVersion: plan.version,
      stepCount: plan.steps.length
    });
    return { task: created, plan, accepted: true, approvalRequired: false };
  }

  async function getTask({ userId, taskId } = {}) {
    if (!userId || !taskId) throw new Error("Verified user and task ID are required.");
    const task = await taskEngine.getTask(taskId, userId);
    if (!task || String(task.user_id) !== String(userId)) return null;
    return task;
  }

  return Object.freeze({ submit, getTask });
}

module.exports = {
  DEFAULT_LIMITS,
  SENSITIVE_ACTIONS,
  normalizePlan,
  createAgentOrchestrationFacade
};
