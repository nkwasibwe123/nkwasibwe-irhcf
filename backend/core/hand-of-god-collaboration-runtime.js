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
      evidenceRef: evidence.evidenceRef || null,
      approvalGrantId: evidence.approvalGrantId || null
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

  function exportState() {
    return Object.freeze({
      schemaVersion: 1,
      aggregateType: "collaboration_runtime",
      runtime: {
        tasks: [...tasks.values()].map((task) => ({
          taskId: task.taskId, title: task.title, description: task.description,
          departmentId: task.departmentId, dependencies: [...task.dependencies],
          capabilities: [...task.capabilities], assigneeId: task.assigneeId,
          state: task.state, createdBy: task.createdBy, createdAt: task.createdAt,
          updatedAt: task.updatedAt, executionEnabled: false
        })),
        audit: audit.map((entry) => ({
          sequence: entry.sequence, type: entry.type, taskId: entry.taskId,
          actorId: entry.actorId, at: entry.at, details: { ...entry.details }
        }))
      }
    });
  }

  function restoreState(snapshot) {
    if (!snapshot || snapshot.schemaVersion !== 1 ||
        snapshot.aggregateType !== "collaboration_runtime" ||
        !snapshot.runtime || typeof snapshot.runtime !== "object" ||
        !Array.isArray(snapshot.runtime.tasks) || !Array.isArray(snapshot.runtime.audit)) {
      throw new TypeError("Unsupported collaboration runtime snapshot");
    }
    if (tasks.size || audit.length) throw new Error("Collaboration runtime must be empty before restore");
    const dto = JSON.parse(JSON.stringify(snapshot));
    if (dto.runtime.tasks.length > maxTasks || dto.runtime.audit.length > 1000000) {
      throw new RangeError("Collaboration snapshot exceeds configured capacity");
    }
    function validTimestamp(value, field) {
      if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) ||
          new Date(value).toISOString() !== value) {
        throw new TypeError(field + " must be a canonical ISO timestamp");
      }
      return value;
    }
    const nextTasks = new Map();
    for (const raw of dto.runtime.tasks) {
      const taskId = id(raw.taskId, "taskId");
      if (nextTasks.has(taskId)) throw new Error("Duplicate collaboration task in snapshot");
      if (!STATES.includes(raw.state) || raw.executionEnabled !== false) {
        throw new Error("Invalid or unsafe collaboration task state");
      }
      const dependencies = uniqueIds(raw.dependencies, "dependencies");
      const capabilities = uniqueIds(raw.capabilities, "capabilities", 20).map((value) => value.toLowerCase());
      if (!capabilities.length) throw new Error("Collaboration task requires capabilities");
      const assigneeId = raw.assigneeId === null ? null : id(raw.assigneeId, "assigneeId");
      const createdBy = id(raw.createdBy, "createdBy");
      const departmentId = id(raw.departmentId, "departmentId");
      const createdAt = validTimestamp(raw.createdAt, "task.createdAt");
      const updatedAt = validTimestamp(raw.updatedAt, "task.updatedAt");
      if (Date.parse(updatedAt) < Date.parse(createdAt)) throw new Error("Task updatedAt precedes createdAt");
      nextTasks.set(taskId, Object.freeze({
        taskId, title: text(raw.title, "title", 180),
        description: text(raw.description, "description", 8000),
        departmentId, dependencies: Object.freeze(dependencies),
        capabilities: Object.freeze(capabilities), assigneeId,
        state: raw.state, createdBy, createdAt, updatedAt, executionEnabled: false
      }));
    }
    for (const task of nextTasks.values()) {
      for (const dependency of task.dependencies) {
        if (!nextTasks.has(dependency) || dependency === task.taskId) {
          throw new Error("Invalid collaboration dependency reference");
        }
      }
    }
    const visiting = new Set(), visited = new Set();
    function visit(taskId) {
      if (visiting.has(taskId)) throw new Error("Collaboration dependency cycle detected in snapshot");
      if (visited.has(taskId)) return;
      visiting.add(taskId);
      for (const dependency of nextTasks.get(taskId).dependencies) visit(dependency);
      visiting.delete(taskId);
      visited.add(taskId);
    }
    for (const taskId of nextTasks.keys()) visit(taskId);

    const nextAudit = dto.runtime.audit.map((entry, index) => {
      if (!entry || entry.sequence !== index + 1) throw new Error("Collaboration audit sequence is not contiguous");
      const taskId = id(entry.taskId, "audit.taskId");
      if (!nextTasks.has(taskId)) throw new Error("Collaboration audit references unknown task");
      const actorId = id(entry.actorId, "audit.actorId");
      const eventType = id(entry.type, "audit.type");
      const at = validTimestamp(entry.at, "audit.at");
      if (!entry.details || typeof entry.details !== "object" || Array.isArray(entry.details)) {
        throw new TypeError("Invalid collaboration audit details");
      }
      return Object.freeze({
        sequence: entry.sequence, type: eventType, taskId, actorId,
        at, details: Object.freeze({ ...entry.details })
      });
    });

    const auditByTask = new Map([...nextTasks.keys()].map(taskId => [taskId, []]));
    for (const entry of nextAudit) auditByTask.get(entry.taskId).push(entry);
    for (const task of nextTasks.values()) {
      const history = auditByTask.get(task.taskId);
      const created = history.filter(entry => entry.type === "task_created");
      if (created.length !== 1 || created[0].actorId !== task.createdBy) {
        throw new Error("Collaboration task must have exactly one matching creation audit event");
      }
      const stateEvents = history.filter(entry => entry.type === "task_state_changed");
      const lastStateEvent = stateEvents[stateEvents.length - 1];
      if (lastStateEvent && lastStateEvent.details.to !== task.state) {
        throw new Error("Collaboration task state does not match its audit history");
      }
      if (["active", "review", "completed"].includes(task.state) && !task.assigneeId) {
        throw new Error("Active, review and completed tasks must retain an assignee identity");
      }
      if (["active", "review", "completed"].includes(task.state) &&
          task.dependencies.some(dependency => nextTasks.get(dependency).state !== "completed")) {
        throw new Error("Task state is inconsistent with incomplete dependencies");
      }
      if (task.state === "completed") {
        if (!lastStateEvent || lastStateEvent.details.to !== "completed" ||
            !lastStateEvent.details.verifierId || !lastStateEvent.details.evidenceRef ||
            lastStateEvent.details.verifierId === task.assigneeId) {
          throw new Error("Completed task lacks independent verification evidence in its audit history");
        }
      }
    }

    if (workforce) {
      for (const task of nextTasks.values()) {
        const needsAssignment = task.assigneeId && !TERMINAL.has(task.state);
        if (needsAssignment) {
          if (typeof workforce.getAssignment !== "function" || typeof workforce.getAgent !== "function") {
            throw new Error("Workforce adapter cannot verify restored task assignments");
          }
          const assignment = workforce.getAssignment(task.taskId);
          const agent = workforce.getAgent(task.assigneeId);
          if (!assignment || assignment.agentId !== task.assigneeId ||
              assignment.departmentId !== task.departmentId || !agent ||
              agent.departmentId !== task.departmentId) {
            throw new Error("Restored collaboration assignment does not match workforce registry");
          }
          if (task.capabilities.some((capability) => !assignment.capabilities.includes(capability))) {
            throw new Error("Restored collaboration capabilities exceed workforce assignment");
          }
        } else if (task.assigneeId && TERMINAL.has(task.state) &&
            typeof workforce.getAssignment === "function" && workforce.getAssignment(task.taskId)) {
          throw new Error("Terminal collaboration task must not retain an active workforce assignment");
        }
      }
    } else if ([...nextTasks.values()].some((task) => task.assigneeId && !TERMINAL.has(task.state))) {
      throw new Error("Workforce adapter is required to restore assigned collaboration tasks");
    }

    for (const [taskId, task] of nextTasks) tasks.set(taskId, task);
    audit.push(...nextAudit);
    return Object.freeze({ taskCount: tasks.size, auditCount: audit.length });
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

  return Object.freeze({ createTask, assign, transition, handoff, getTask, listTasks, getAuditLog, exportState, restoreState, getStates: () => STATES });
}

module.exports = { STATES, createCollaborationRuntime };
