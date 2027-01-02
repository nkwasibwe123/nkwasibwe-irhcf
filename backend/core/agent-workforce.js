"use strict";

/**
 * Nkwasibwe IRHCF Autonomous Agent Workforce.
 *
 * Coordinates specialist agents as a bounded dependency graph. The workforce
 * owns delegation, checkpoints, retries and review; injected executors retain
 * responsibility for provider access and real-world side effects.
 *
 * No provider, paid service, database, or infrastructure is created here.
 */

const crypto = require("node:crypto");
const AGENT_ID = /^[a-z][a-z0-9_]{1,63}$/;
const TERMINAL = new Set(["completed", "failed", "blocked", "cancelled"]);

function clean(value, max = 1000) {
  return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
}

function boundedInteger(value, fallback, min, max) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.trunc(parsed))) : fallback;
}

function normalizeAgentTask(item, index) {
  if (!item || typeof item !== "object") throw new TypeError("Agent task must be an object.");
  const id = clean(item.id, 64).toLowerCase();
  const agent = clean(item.agent, 64).toLowerCase();
  if (!AGENT_ID.test(id) || !AGENT_ID.test(agent)) throw new Error("Agent task and agent identifiers must be stable lowercase names.");
  const dependsOn = Array.isArray(item.dependsOn) ? [...new Set(item.dependsOn.map(value => clean(value, 64).toLowerCase()))] : [];
  return {
    id, agent, title: clean(item.title || id, 120),
    description: clean(item.description, 4000),
    dependsOn, order: Number.isFinite(item.order) ? item.order : index + 1,
    risk: ["read_only", "internal_write", "external_side_effect"].includes(item.risk) ? item.risk : "read_only",
    maxAttempts: boundedInteger(item.maxAttempts, 2, 1, 3)
  };
}

function validateAgentPlan(tasks) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 64) {
    throw new Error("Workforce plan must contain between 1 and 64 agent tasks.");
  }
  const normalized = tasks.map(normalizeAgentTask);
  const byId = new Map();
  for (const task of normalized) {
    if (byId.has(task.id)) throw new Error("Duplicate agent task id: " + task.id);
    byId.set(task.id, task);
  }
  for (const task of normalized) {
    for (const dependency of task.dependsOn) {
      if (!byId.has(dependency)) throw new Error("Unknown dependency " + dependency + " for " + task.id);
      if (dependency === task.id) throw new Error("Agent task cannot depend on itself.");
    }
  }

  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw new Error("Agent workforce plan contains a dependency cycle.");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id).dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const task of byId.keys()) visit(task);

  return normalized.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

function createAgentWorkforce({
  executeAgent,
  reviewAgent = null,
  checkpoint = async () => {},
  authorize = async () => false,
  clock = () => new Date()
} = {}) {
  if (typeof executeAgent !== "function") throw new Error("Workforce requires an injected agent executor.");

  async function run({
    plan, task, userId, taskId = null, context = {},
    maxConcurrency = 2, signal = null, requireReview = true, resumeFrom = null
  } = {}) {
    const tasks = validateAgentPlan(plan);
    if (!clean(task, 4000)) throw new Error("A non-empty parent task is required.");
    if (!userId) throw new Error("Authenticated user id is required.");
    const concurrency = boundedInteger(maxConcurrency, 2, 1, 4);
    const planFingerprint = crypto.createHash("sha256").update(JSON.stringify(tasks)).digest("hex");
    if (resumeFrom?.planFingerprint && resumeFrom.planFingerprint !== planFingerprint) {
      throw new Error("Saved workforce checkpoint does not match the current agent plan.");
    }
    const savedStates = new Map((Array.isArray(resumeFrom?.agentTasks) ? resumeFrom.agentTasks : [])
      .filter(item => item && typeof item.id === "string").map(item => [item.id, item]));
    const states = new Map(tasks.map(item => {
      const saved = savedStates.get(item.id);
      const reusable = saved && saved.agent === item.agent && saved.status === "completed" && saved.output != null;
      return [item.id, reusable ? {
        id: item.id, agent: item.agent, status: "completed", attempts: boundedInteger(saved.attempts, 1, 1, 3),
        startedAt: saved.startedAt || null, completedAt: saved.completedAt || null, output: saved.output, error: null
      } : {
        id: item.id, agent: item.agent, status: "pending", attempts: boundedInteger(saved?.attempts, 0, 0, 3),
        startedAt: null, completedAt: null, output: null, error: saved?.error || null
      }];
    }));
    const outputs = new Map([...states.entries()].filter(([, value]) => value.status === "completed").map(([id, value]) => [id, value.output]));
    const startedAt = clock().toISOString();
    let active = 0;
    let stopped = false;

    const emit = async (item, patch = {}) => {
      const next = { ...states.get(item.id), ...patch };
      states.set(item.id, next);
      await checkpoint({
        taskId, userId, agentTaskId: item.id, agent: item.agent,
        status: next.status, attempts: next.attempts,
        error: next.error, at: clock().toISOString(),
        workforce: { schemaVersion: 1, planFingerprint, agentTasks: tasks.map(taskItem => ({ ...states.get(taskItem.id) })) }
      });
    };

    const runOne = async item => {
      const state = states.get(item.id);
      state.attempts += 1;
      state.status = "running";
      state.startedAt = clock().toISOString();
      await emit(item, state);
      try {
        if (signal?.aborted) {
          const error = new Error("Workforce execution was cancelled.");
          error.code = "WORKFORCE_CANCELLED";
          throw error;
        }
        if (item.risk === "external_side_effect") {
          const approved = await authorize({ userId, taskId, agentTask: item, context });
          if (approved !== true) {
            await emit(item, { status: "blocked", error: "Explicit authorization is required." });
            return;
          }
        }
        const dependencies = Object.fromEntries(item.dependsOn.map(id => [id, outputs.get(id)]));
        const output = await executeAgent({
          agent: item.agent, agentTask: item, task: clean(task, 4000),
          userId, taskId, context, dependencies, signal,
          attempt: state.attempts
        });
        if (output == null || output?.success === false || output?.verified === false) {
          throw new Error(clean(output?.error || output?.reason || "Agent did not return an acceptable result.", 500));
        }
        outputs.set(item.id, output);
        await emit(item, { status: "completed", output, completedAt: clock().toISOString(), error: null });
      } catch (error) {
        const cancelled = signal?.aborted || error?.code === "WORKFORCE_CANCELLED";
        const retryable = error?.retryable === true || ["ETIMEDOUT", "ECONNRESET", "PROVIDER_UNAVAILABLE", "PROVIDER_EXECUTION_TIMEOUT"].includes(error?.code);
        const retry = !cancelled && retryable && state.attempts < item.maxAttempts;
        await emit(item, {
          status: cancelled ? "cancelled" : retry ? "pending" : "failed",
          error: clean(error?.message || error, 500)
        });
      }
    };

    while (true) {
      if (signal?.aborted) stopped = true;
      const pending = tasks.filter(item => states.get(item.id).status === "pending");
      for (const item of pending) {
        const dependencies = item.dependsOn.map(id => states.get(id));
        if (dependencies.some(value => ["failed", "blocked", "cancelled"].includes(value.status))) {
          await emit(item, { status: "blocked", error: "A required dependency did not complete." });
        }
      }
      const ready = tasks.filter(item =>
        states.get(item.id).status === "pending" &&
        item.dependsOn.every(id => states.get(id).status === "completed")
      );
      if (!stopped && ready.length && active < concurrency) {
        const batch = ready.slice(0, concurrency - active);
        active += batch.length;
        await Promise.all(batch.map(async item => {
          try { await runOne(item); } finally { active -= 1; }
        }));
        continue;
      }
      const values = [...states.values()];
      if (values.every(value => TERMINAL.has(value.status))) break;
      if (stopped) {
        for (const item of tasks) {
          if (!TERMINAL.has(states.get(item.id).status)) await emit(item, { status: "cancelled", error: "Workforce cancelled." });
        }
        break;
      }
      if (!ready.length && active === 0) {
        for (const item of tasks) {
          if (!TERMINAL.has(states.get(item.id).status)) await emit(item, { status: "blocked", error: "No runnable dependency path remains." });
        }
        break;
      }
    }

    const completed = tasks.filter(item => states.get(item.id).status === "completed");
    const failed = tasks.filter(item => ["failed", "blocked", "cancelled"].includes(states.get(item.id).status));
    let review = { status: "not_requested" };
    if (requireReview && completed.length && typeof reviewAgent === "function") {
      try {
        const result = await reviewAgent({
          task: clean(task, 4000), userId, taskId, context,
          outputs: completed.map(item => ({ id: item.id, agent: item.agent, output: outputs.get(item.id) })),
          failed: failed.map(item => ({ id: item.id, status: states.get(item.id).status, error: states.get(item.id).error }))
        });
        review = result?.approved === true
          ? { status: "approved", findings: result.findings || [] }
          : { status: "changes_required", findings: result?.findings || [], reason: clean(result?.reason, 1000) };
      } catch (error) {
        review = { status: "unavailable", reason: clean(error?.message || error, 1000) };
      }
      await checkpoint({ taskId, userId, event: "independent_review", review, at: clock().toISOString() });
    } else if (requireReview) {
      review = { status: "unavailable", reason: "No independent review agent is configured." };
    }

    const allCompleted = completed.length === tasks.length;
    const reviewPassed = !requireReview || review.status === "approved";
    return {
      status: allCompleted && reviewPassed ? "completed" : failed.length ? "partial" : "review_required",
      planFingerprint, startedAt, completedAt: clock().toISOString(),
      total: tasks.length, completed: completed.length, failed: failed.length,
      maxConcurrency: concurrency, review,
      agentTasks: tasks.map(item => states.get(item.id))
    };
  }

  return { run };
}

module.exports = { validateAgentPlan, createAgentWorkforce };
