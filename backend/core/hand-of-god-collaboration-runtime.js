"use strict";

/**
 * HAND OF GOD Collaboration Runtime
 * Deterministic coordination only: no shell, network, model, or code execution.
 * Integrators must authenticate actors and enforce grants outside this module.
 */

const STATES = Object.freeze(["planned", "ready", "active", "blocked", "review", "completed", "cancelled"]);
const TERMINAL = new Set(["completed", "cancelled"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function id(value, field) {
  if (typeof value !== "string" || !ID.test(value.trim())) throw new TypeError(field + " must be a valid identifier");
  return value.trim();
}
function text(value, field, max = 2000) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new TypeError(field + " is empty or too long");
  return value.trim();
}
function uniqueIds(values, field, max = 50) {
  if (!Array.isArray(values) || values.length > max) throw new TypeError(field + " must be an array of at most " + max + " identifiers");
  const result = values.map((v) => id(v, field));
  if (new Set(result).size !== result.length) throw new Error(field + " contains duplicates");
  return result;
}

function createCollaborationRuntime(options = {}) {
  const tasks = new Map();
  const audit = [];
  const now = typeof options.now === "function" ? options.now : () => new Date().toISOString();
  const workforce = options.workforce || null;
  const maxTasks = Number.isInteger(options.maxTasks) ? options.maxTasks : 10000;

  function stamp() {
    const value = now();
    if (!Number.isFinite(Date.parse(value))) throw new TypeError("Clock must return a valid date");
    return new Date(value).toISOString();
  }
  function record(type, taskId, actorId, details = {}) {
    audit.push(Object.freeze({ sequence: audit.length + 1, type, taskId, actorId, at: stamp(), details: Object.freeze({ ...details }) }));
  }
  function get(taskId) {
    const task = tasks.get(id(taskId, "taskId"));
    if (!task) throw new Error("Collaboration task not found");
    return task;
  }
  function assertNoCycle(taskId, dependencies) {
    const visiting = new Set();
    const visited = new Set();
    function visit(current) {
      if (current === taskId) throw new Error("Task dependency cycle detected");
      if (visiting.has(current)) throw new Error("Existing dependency cycle detected");
      if (visited.has(current)) return;
      visiting.add(current);
      const task = tasks.get(current);
      if (task) for (const dep of task.dependencies) visit(dep);
      visiting.delete(current);
      visited.add(current);
    }
    for (const dependency of dependencies) visit(dependency);
  }
  function update(task, patch, event, actorId, details = {}) {
    const updated = Object.freeze({ ...task, ...patch, updatedAt: stamp() });
    tasks.set(task.taskId, updated);
    record(event, task.taskId, actorId, details);
    return updated;
  }

  function createTask(input = {}) {
    if (tasks.size >= maxTasks) throw new Error("Collaboration task capacity reached");
    const taskId = id(input.taskId, "taskId");
    if (tasks.has(taskId)) throw new Error("Task already exists");
    const actorId = id(input.createdBy, "createdBy");
    const dependencies = uniqueIds(input.dependencies || [], "dependencies");
    for (const dep of dependencies) if (!tasks.has(dep)) throw new Error("Unknown dependency: " + dep);
    assertNoCycle(taskId, dependencies);
    const createdAt = stamp();
    const task = Object.freeze({
      taskId,
      title: text(input.title, "title", 180),
      description: text(input.description, "description", 8000),
      departmentId: id(input.departmentId, "departmentId"),
      dependencies: Object.freeze(dependencies),
      capabilities: Object.freeze(uniqueIds(input.capabilities || ["software"], "capabilities", 20).map((value) => value.toLowerCase())),
      assigneeId: null,
      state: dependencies.length ? "planned" : "ready",
      createdBy: actorId,
      createdAt,
      updatedAt: createdAt,
      executionEnabled: false
    });
    tasks.set(taskId, task);
    record("task_created", taskId, actorId, { dependencies });
    return task;
  }

  function assign(taskId, agentId, actorId) {
    const task = get(taskId);
    const agent = id(agentId, "agentId");
    const actor = id(actorId, "actorId");
    if (TERMINAL.has(task.state)) throw new Error("Terminal task cannot be assigned");
    if (task.state === "active" || task.state === "review") throw new Error("Pause or return task before reassignment");
    if (task.dependencies.some((dep) => tasks.get(dep).state !== "completed")) throw new Error("Dependencies are not complete");
    if (!workforce || typeof workforce.getAgent !== "function" ||
        typeof workforce.assignTask !== "function" || typeof workforce.releaseTask !== "function") {
      throw new Error("A trusted workforce adapter with getAgent, assignTask and releaseTask is required");
    }
    const agentRecord = workforce.getAgent(agent);
    if (!agentRecord || agentRecord.departmentId !== task.departmentId || !["available", "assigned", "busy"].includes(agentRecord.state)) {
      throw new Error("Assignee is unavailable or belongs to another department");
    }
    workforce.assignTask({ taskId: task.taskId, agentId: agent, departmentId: task.departmentId, capabilities: task.capabilities });
    return update(task, { assigneeId: agent, state: "ready" }, "task_assigned", actor, { agentId: agent });
  }

  function transition(taskId, nextState, actorId, evidence = {}) {
    const task = get(taskId);
    const actor = id(actorId, "actorId");
    if (!STATES.includes(nextState)) throw new Error("Unknown task state");
    const allowed = {
      planned: ["ready", "blocked", "cancelled"],
      ready: ["active", "blocked", "cancelled"],
      active: ["blocked", "review", "cancelled"],
      blocked: ["ready", "cancelled"],
      review: ["active", "completed", "blocked"],
      completed: [],
      cancelled: []
    };
    if (!allowed[task.state].includes(nextState)) throw new Error("Invalid collaboration transition " + task.state + " -> " + nextState);
    if (nextState === "active") {
      if (!task.assigneeId) throw new Error("Assign a registered agent before activation");
      if (task.dependencies.some((dep) => tasks.get(dep).state !== "completed")) throw new Error("Dependencies are not complete");
      if (evidence.approved !== true) throw new Error("Explicit approval is required to activate work");
    }
    if (nextState === "completed") {
      if (evidence.verified !== true || !evidence.verifierId || !evidence.evidenceRef) {
        throw new Error("Independent verification and evidence reference are required");
      }
      if (evidence.verifierId === task.assigneeId) throw new Error("Assignee cannot independently verify own work");
    }
    if (nextState === "completed" || nextState === "cancelled") {
      if (task.assigneeId && workforce && typeof workforce.releaseTask === "function") workforce.releaseTask(task.taskId);
    }
    return update(task, { state: nextState }, "task_state_changed", actor, {
      from: task.state, to: nextState,
      verifierId: evidence.verifierId || null,
      evidenceRef: evidence.evidenceRef || null
    });
  }

  function handoff(taskId, nextAgentId, actorId, reason) {
    const task = get(taskId);
    const nextAgent = id(nextAgentId, "nextAgentId");
    const actor = id(actorId, "actorId");
    if (TERMINAL.has(task.state)) throw new Error("Terminal task cannot be handed off");
    if (!task.assigneeId) throw new Error("Task has no current assignee");
    if (!workforce || typeof workforce.getAgent !== "function" ||
        typeof workforce.assignTask !== "function" || typeof workforce.releaseTask !== "function") {
      throw new Error("Trusted workforce adapter is required");
    }
    const candidate = workforce.getAgent(nextAgent);
    if (!candidate || candidate.departmentId !== task.departmentId || !["available", "assigned", "busy"].includes(candidate.state)) {
      throw new Error("Handoff target is unavailable or outside the task department");
    }
    const previousAgentId = task.assigneeId;
    workforce.releaseTask(task.taskId);
    try {
      workforce.assignTask({ taskId: task.taskId, agentId: nextAgent, departmentId: task.departmentId, capabilities: task.capabilities });
    } catch (error) {
      workforce.assignTask({ taskId: task.taskId, agentId: previousAgentId, departmentId: task.departmentId, capabilities: task.capabilities });
      throw error;
    }
    return update(task, { assigneeId: nextAgent, state: "ready" }, "task_handed_off", actor, {
      previousAgentId, nextAgentId: nextAgent, reason: text(reason, "reason", 500)
    });
  }

  function getTask(taskId) { return tasks.get(id(taskId, "taskId")) || null; }
  function listTasks(filter = {}) {
    return [...tasks.values()]
      .filter((task) => !filter.departmentId || task.departmentId === filter.departmentId)
      .filter((task) => !filter.state || task.state === filter.state)
      .filter((task) => !filter.assigneeId || task.assigneeId === filter.assigneeId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.taskId.localeCompare(b.taskId));
  }
  function getAuditLog(afterSequence = 0) {
    if (!Number.isInteger(afterSequence) || afterSequence < 0) throw new RangeError("afterSequence must be a non-negative integer");
    return audit.filter((entry) => entry.sequence > afterSequence);
  }

  return Object.freeze({ createTask, assign, transition, handoff, getTask, listTasks, getAuditLog, getStates: () => STATES });
}

module.exports = { STATES, createCollaborationRuntime };
