"use strict";

const { createWorkforceRegistry } = require("./hand-of-god-agent-workforce");
const { createCollaborationRuntime } = require("./hand-of-god-collaboration-runtime");

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
function validId(value, field) {
  if (typeof value !== "string" || !ID.test(value.trim())) throw new TypeError(field + " must be a valid identifier");
  return value.trim();
}

/**
 * Transactional workforce + collaboration service.
 * The two in-memory aggregates are committed together through repository.saveMany().
 * The host must provide authenticated identity and trusted approval/verification adapters.
 */
function createDurableCollaborationService(options = {}) {
  const { repository } = options;
  if (!repository || typeof repository.load !== "function" || typeof repository.saveMany !== "function") {
    throw new TypeError("A state repository with load() and atomic saveMany() is required");
  }
  const workforceId = validId(options.workforceId, "workforceId");
  const collaborationId = validId(options.collaborationId, "collaborationId");
  if (workforceId === collaborationId) throw new Error("Workforce and collaboration aggregate IDs must differ");
  if (typeof options.actorIdProvider !== "function") throw new TypeError("A trusted authenticated actorIdProvider is required");
  const ownerActorId = validId(options.ownerActorId, "ownerActorId");
  const authorizeActivation = options.authorizeActivation;
  const verifyCompletion = options.verifyCompletion;
  const resolveWorkerAgentId = options.resolveWorkerAgentId;
  const now = options.now;
  const maxTasks = options.maxTasks;
  let workforce, collaboration, workforceRevision = 0, collaborationRevision = 0;
  let initialized = false, closed = false, queue = Promise.resolve(), lastError = null;

  function build(snapshotWorkforce, snapshotCollaboration) {
    const nextWorkforce = createWorkforceRegistry({ now });
    if (snapshotWorkforce) nextWorkforce.restoreState(snapshotWorkforce);
    const nextCollaboration = createCollaborationRuntime({ workforce: nextWorkforce, now, maxTasks });
    if (snapshotCollaboration) nextCollaboration.restoreState(snapshotCollaboration);
    return { workforce: nextWorkforce, collaboration: nextCollaboration };
  }
  function assertReady() {
    if (closed) throw new Error("Durable collaboration service is closed");
    if (!initialized || !workforce || !collaboration) throw new Error("Durable collaboration service is not initialized");
  }
  function enqueue(operation) {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  }
  async function actor() {
    return validId(await options.actorIdProvider(), "authenticatedActorId");
  }
  function restoreCommitted(snapshotWorkforce, snapshotCollaboration) {
    const rebuilt = build(snapshotWorkforce, snapshotCollaboration);
    workforce = rebuilt.workforce;
    collaboration = rebuilt.collaboration;
  }
  async function initialize() {
    return enqueue(async () => {
      if (initialized) return statusSnapshot();
      const [storedWorkforce, storedCollaboration] = await Promise.all([
        repository.load("workforce_registry", workforceId),
        repository.load("collaboration_runtime", collaborationId)
      ]);
      if (!!storedWorkforce !== !!storedCollaboration) {
        throw new Error("Workforce and collaboration snapshots must either both exist or both be absent");
      }
      const built = build(storedWorkforce?.snapshot || null, storedCollaboration?.snapshot || null);
      workforce = built.workforce;
      collaboration = built.collaboration;
      workforceRevision = storedWorkforce?.revision || 0;
      collaborationRevision = storedCollaboration?.revision || 0;
      if (!storedWorkforce) {
        const actorId = await actor();
        const results = await repository.saveMany([
          { aggregateType: "workforce_registry", aggregateId: workforceId, expectedRevision: 0, snapshot: workforce.exportState(), eventType: "workforce_initialized" },
          { aggregateType: "collaboration_runtime", aggregateId: collaborationId, expectedRevision: 0, snapshot: collaboration.exportState(), eventType: "collaboration_initialized" }
        ], actorId);
        for (const item of results) {
          if (item.aggregateType === "workforce_registry") workforceRevision = item.revision;
          if (item.aggregateType === "collaboration_runtime") collaborationRevision = item.revision;
        }
      }
      initialized = true;
      return statusSnapshot();
    });
  }
  function statusSnapshot() {
    return Object.freeze({
      initialized, closed, workforceRevision, collaborationRevision,
      agentCount: workforce ? workforce.listAgents().length : 0,
      taskCount: collaboration ? collaboration.listTasks().length : 0,
      assignmentCount: workforce ? workforce.exportState().registry.assignments.length : 0,
      executionEnabled: false,
      lastError: lastError ? String(lastError.message || lastError).slice(0, 300) : null
    });
  }
  async function recoverInternal() {
    const [storedWorkforce, storedCollaboration] = await Promise.all([
      repository.load("workforce_registry", workforceId),
      repository.load("collaboration_runtime", collaborationId)
    ]);
    if (!storedWorkforce || !storedCollaboration) {
      throw new Error("Cannot recover a partial workforce/collaboration aggregate pair");
    }
    const rebuilt = build(storedWorkforce.snapshot, storedCollaboration.snapshot);
    workforce = rebuilt.workforce;
    collaboration = rebuilt.collaboration;
    workforceRevision = storedWorkforce.revision;
    collaborationRevision = storedCollaboration.revision;
    initialized = true;
    lastError = null;
    return statusSnapshot();
  }

  async function mutate(eventName, operation) {
    return enqueue(async () => {
      assertReady();
      const actorId = await actor();
      const beforeWorkforce = workforce.exportState();
      const beforeCollaboration = collaboration.exportState();
      let value;
      try {
        value = await operation(actorId);
      } catch (error) {
        lastError = error;
        try { restoreCommitted(beforeWorkforce, beforeCollaboration); }
        catch (restoreError) {
          initialized = false;
          workforce = null;
          collaboration = null;
          lastError = restoreError;
          throw new Error("Command failed and in-memory rollback failed; service is unavailable pending recovery");
        }
        throw error;
      }
      try {
        const saved = await repository.saveMany([
          { aggregateType: "workforce_registry", aggregateId: workforceId, expectedRevision: workforceRevision, snapshot: workforce.exportState(), eventType: "workforce_" + eventName, details: { operation: eventName } },
          { aggregateType: "collaboration_runtime", aggregateId: collaborationId, expectedRevision: collaborationRevision, snapshot: collaboration.exportState(), eventType: "collaboration_" + eventName, details: { operation: eventName } }
        ], actorId);
        for (const item of saved) {
          if (item.aggregateType === "workforce_registry") workforceRevision = item.revision;
          if (item.aggregateType === "collaboration_runtime") collaborationRevision = item.revision;
        }
        lastError = null;
        return value;
      } catch (error) {
        lastError = error;
        try { await recoverInternal(); }
        catch (recoveryError) {
          initialized = false;
          workforce = null;
          collaboration = null;
          lastError = recoveryError;
          throw new Error("Persistence outcome could not be reconciled; service is unavailable pending recovery");
        }
        throw error;
      }
    });
  }
  function requireOwner(actorId) {
    if (actorId !== ownerActorId) throw new Error("Only the authenticated platform owner may manage the specialist workforce");
  }
  async function getStatus() {
    return enqueue(async () => statusSnapshot());
  }
  async function registerAgent(input = {}) {
    return mutate("agent_registered", async (actorId) => {
      requireOwner(actorId);
      return workforce.registerAgent(input);
    });
  }
  async function createTask(input = {}) {
    return mutate("task_created", async (actorId) => {
      requireOwner(actorId);
      const taskInput = { ...input, createdBy: actorId };
      delete taskInput.assigneeId;
      delete taskInput.state;
      delete taskInput.executionEnabled;
      return collaboration.createTask(taskInput);
    });
  }
  async function assign(taskId, agentId) {
    return mutate("task_assigned", async (actorId) => {
      requireOwner(actorId);
      return collaboration.assign(taskId, agentId, actorId);
    });
  }
  async function transition(taskId, nextState, evidence = {}) {
    return mutate("task_transitioned", async (actorId) => {
      const task = collaboration.getTask(taskId);
      if (!task) throw new Error("Collaboration task not found");
      const trustedEvidence = {};
      if (nextState === "active" || nextState === "cancelled") requireOwner(actorId);
      let workerAgentId = null;
      if (actorId !== ownerActorId && ["review","blocked","ready"].includes(nextState)) {
        if (typeof resolveWorkerAgentId !== "function") throw new Error("Trusted worker identity resolver is not configured");
        workerAgentId = await resolveWorkerAgentId(actorId);
        if (!workerAgentId) throw new Error("No active worker identity is bound to this authenticated account");
      }
      if (nextState === "review" && workerAgentId !== task.assigneeId) {
        throw new Error("Only the assigned worker may submit a task for review");
      }
      if (nextState === "blocked" && actorId !== ownerActorId && workerAgentId !== task.assigneeId) {
        throw new Error("Only the owner or assigned worker may block a task");
      }
      if (nextState === "ready" && actorId !== ownerActorId && workerAgentId !== task.assigneeId) {
        throw new Error("Only the owner or assigned worker may resume a task");
      }
      if (nextState === "active") {
        requireOwner(actorId);
        if (typeof authorizeActivation !== "function") throw new Error("Trusted owner-consent approval adapter is not configured");
        const approval = await authorizeActivation({ actorId, taskId: task.taskId, departmentId: task.departmentId });
        if (!approval || approval.allowed !== true || typeof approval.grantId !== "string" || !approval.grantId.trim()) {
          throw new Error("Owner consent is required before activating this task");
        }
        trustedEvidence.approved = true;
        trustedEvidence.approvalGrantId = approval.grantId;
      }
      if (nextState === "completed") {
        if (typeof verifyCompletion !== "function") throw new Error("Independent completion verifier is not configured");
        const verification = await verifyCompletion({
          actorId, taskId: task.taskId, assigneeId: task.assigneeId,
          taskCreatorId: task.createdBy || null,
          submittedEvidenceRef: evidence.evidenceRef || null,
          submittedEvidencePartId: evidence.partId || null,
          submittedEvidenceGrantId: evidence.grantId || null
        });
        if (!verification || verification.verified !== true ||
            !verification.verifierId || verification.verifierId !== actorId ||
            verification.verifierId === task.assigneeId || !verification.evidenceRef) {
          throw new Error("Independent verification and traceable evidence are required");
        }
        trustedEvidence.verified = true;
        trustedEvidence.verifierId = verification.verifierId;
        trustedEvidence.evidenceRef = verification.evidenceRef;
      }
      return collaboration.transition(taskId, nextState, actorId, trustedEvidence);
    });
  }
  async function handoff(taskId, nextAgentId, reason) {
    return mutate("task_handed_off", async (actorId) => {
      requireOwner(actorId);
      return collaboration.handoff(taskId, nextAgentId, actorId, reason);
    });
  }
  async function getTask(taskId) {
    return enqueue(async () => { assertReady(); return collaboration.getTask(taskId); });
  }
  async function listTasks(filter = {}) {
    return enqueue(async () => { assertReady(); return collaboration.listTasks(filter); });
  }
  async function listAgents(filter = {}) {
    return enqueue(async () => { assertReady(); return workforce.listAgents(filter); });
  }
  async function reserveAgentTask(input = {}) {
    const reservationId = validId(input.reservationId, "reservationId");
    const agentId = validId(input.agentId, "agentId");
    const departmentId = validId(input.departmentId, "departmentId");
    if (!Array.isArray(input.capabilities) || input.capabilities.length < 1) {
      throw new TypeError("At least one required worker capability is required");
    }
    return mutate("agent_capacity_reserved", async actorId => {
      requireOwner(actorId);
      workforce.assignTask({
        taskId: reservationId,
        agentId,
        departmentId,
        capabilities: input.capabilities
      });
      return { reservationId, agentId, departmentId };
    });
  }
  async function releaseAgentTask(reservationIdValue) {
    const reservationId = validId(reservationIdValue, "reservationId");
    return mutate("agent_capacity_released", async actorId => {
      requireOwner(actorId);
      return workforce.releaseTask(reservationId);
    });
  }
  async function getAuditLog(afterSequence = 0) {
    return enqueue(async () => { assertReady(); return collaboration.getAuditLog(afterSequence); });
  }
  async function close() {
    return enqueue(async () => { closed = true; initialized = false; workforce = null; collaboration = null; return true; });
  }

  return Object.freeze({
    initialize, getStatus, registerAgent, createTask, assign, transition, handoff,
    getTask, listTasks, listAgents, reserveAgentTask, releaseAgentTask, getAuditLog, close
  });
}

module.exports = { createDurableCollaborationService };
