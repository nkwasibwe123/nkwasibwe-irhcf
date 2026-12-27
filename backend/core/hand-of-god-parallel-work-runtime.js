"use strict";

/**
 * HAND OF GOD bounded parallel-work coordinator.
 * "Pages" are logical isolated workspaces/worker slots, not browser tabs.
 * This module plans and reconciles work; a trusted host must run each worker
 * inside an isolated sandbox and enforce consent, budgets, cancellation and IO.
 */
const MAX_PARTS = 256;
const MAX_CONCURRENCY = 256;
const PLAN_STATES = Object.freeze(["planned", "running", "review", "completed", "failed", "cancelled"]);
const PART_STATES = Object.freeze(["blocked", "ready", "running", "submitted", "accepted", "rejected", "failed", "cancelled"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const OUTPUT_KEY = /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,119}$/;

function identifier(value, field) {
  if (typeof value !== "string" || !ID.test(value.trim())) throw new TypeError(field + " must be a valid identifier");
  return value.trim();
}
function requiredText(value, field, max = 2000) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new TypeError(field + " is empty or too long");
  return value.trim();
}
function createParallelWorkRuntime(options = {}) {
  const plans = new Map();
  const now = typeof options.now === "function" ? options.now : () => new Date().toISOString();
  const maxParts = Number.isInteger(options.maxParts) ? options.maxParts : MAX_PARTS;
  const maxConcurrency = Number.isInteger(options.maxConcurrency) ? options.maxConcurrency : 32;
  if (maxParts < 1 || maxParts > MAX_PARTS) throw new RangeError("maxParts must be 1..256");
  if (maxConcurrency < 1 || maxConcurrency > MAX_CONCURRENCY) throw new RangeError("maxConcurrency must be 1..256");

  function stamp() {
    const value = now();
    if (!Number.isFinite(Date.parse(value))) throw new TypeError("Clock must return a valid date");
    return new Date(value).toISOString();
  }
  function audit(plan, type, actorId, details = {}) {
    plan.audit.push(Object.freeze({ sequence: plan.audit.length + 1, type, actorId, at: stamp(), details: Object.freeze({ ...details }) }));
  }
  function getPlan(planId) {
    const plan = plans.get(identifier(planId, "planId"));
    if (!plan) throw new Error("Parallel work plan not found");
    return plan;
  }
  function publicPart(part) {
    return Object.freeze({
      ...part,
      dependencies: Object.freeze([...part.dependencies]),
      requiredCapabilities: Object.freeze([...part.requiredCapabilities]),
      output: part.output ? Object.freeze({ ...part.output }) : null
    });
  }
  function refreshReadiness(plan) {
    for (const part of plan.parts.values()) {
      if (part.state !== "blocked") continue;
      if (part.dependencies.every((dep) => plan.parts.get(dep).state === "accepted")) {
        part.state = "ready";
      }
    }
  }
  function updatePlanState(plan) {
    const states = [...plan.parts.values()].map((part) => part.state);
    if (states.every((state) => state === "accepted")) plan.state = "review";
    else if (states.some((state) => state === "failed" || state === "rejected")) plan.state = "failed";
    else if (states.every((state) => state === "cancelled" || state === "accepted")) plan.state = "cancelled";
    else if (states.some((state) => state === "running" || state === "submitted" || state === "accepted")) plan.state = "running";
    else plan.state = "planned";
    plan.updatedAt = stamp();
  }
  function createPlan(input = {}) {
    const planId = identifier(input.planId, "planId");
    if (plans.has(planId)) throw new Error("Parallel work plan already exists");
    const ownerId = identifier(input.createdBy, "createdBy");
    const rawParts = input.parts;
    if (!Array.isArray(rawParts) || rawParts.length < 1 || rawParts.length > maxParts) {
      throw new RangeError("Plan must contain 1.." + maxParts + " parts");
    }
    const concurrency = input.maxConcurrency === undefined ? Math.min(maxConcurrency, rawParts.length) : input.maxConcurrency;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > maxConcurrency) {
      throw new RangeError("maxConcurrency exceeds configured safe limit");
    }
    const partMap = new Map();
    for (const raw of rawParts) {
      const partId = identifier(raw.partId, "partId");
      if (partMap.has(partId)) throw new Error("Duplicate partId: " + partId);
      const dependencies = raw.dependencies || [];
      if (!Array.isArray(dependencies) || dependencies.length > maxParts) throw new TypeError("Invalid dependencies");
      const normalized = dependencies.map((dep) => identifier(dep, "dependency"));
      if (new Set(normalized).size !== normalized.length) throw new Error("Duplicate part dependency");
      partMap.set(partId, {
        partId,
        title: requiredText(raw.title, "part title", 180),
        instruction: requiredText(raw.instruction, "part instruction", 8000),
        departmentId: raw.departmentId === undefined ? null : identifier(raw.departmentId, "departmentId"),
        requiredCapabilities: raw.requiredCapabilities === undefined ? [] : (() => {
          if (!Array.isArray(raw.requiredCapabilities) || raw.requiredCapabilities.length < 1 || raw.requiredCapabilities.length > 20) {
            throw new TypeError("requiredCapabilities must contain 1..20 capability identifiers");
          }
          const values = raw.requiredCapabilities.map((value) => {
            if (typeof value !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(value.trim())) throw new TypeError("Invalid required capability");
            return value.trim();
          });
          if (new Set(values).size !== values.length) throw new Error("Duplicate required capability");
          return values;
        })(),
        dependencies: normalized,
        requiredOutputs: Array.isArray(raw.requiredOutputs) ? raw.requiredOutputs.map((v) => { if (typeof v !== "string" || !OUTPUT_KEY.test(v.trim())) throw new TypeError("required output must be a valid identifier"); return v.trim(); }) : [],
        state: normalized.length ? "blocked" : "ready",
        workerId: null,
        output: null,
        evidenceRef: null,
        verifierId: null,
        createdAt: stamp()
      });
    }
    for (const part of partMap.values()) {
      for (const dep of part.dependencies) if (!partMap.has(dep)) throw new Error("Unknown part dependency: " + dep);
      if (part.dependencies.includes(part.partId)) throw new Error("Part cannot depend on itself");
    }
    const visiting = new Set(), visited = new Set();
    function visit(partId) {
      if (visiting.has(partId)) throw new Error("Parallel plan dependency cycle detected");
      if (visited.has(partId)) return;
      visiting.add(partId);
      for (const dep of partMap.get(partId).dependencies) visit(dep);
      visiting.delete(partId);
      visited.add(partId);
    }
    for (const partId of partMap.keys()) visit(partId);

    const plan = {
      planId, title: requiredText(input.title, "title", 180),
      description: requiredText(input.description, "description", 8000),
      createdBy: ownerId, maxConcurrency: concurrency, maxParts: rawParts.length,
      state: "planned", parts: partMap, audit: [], createdAt: stamp(), updatedAt: stamp(),
      executionEnabled: false, mergedResult: null
    };
    plans.set(planId, plan);
    audit(plan, "plan_created", ownerId, { partCount: rawParts.length, maxConcurrency: concurrency });
    return getSnapshot(planId);
  }
  function claimReady(planId, workerId, limit = 1) {
    const plan = getPlan(planId);
    const worker = identifier(workerId, "workerId");
    if (plan.state === "cancelled" || plan.state === "failed" || plan.state === "completed") throw new Error("Plan is not accepting workers");
    if (!Number.isInteger(limit) || limit < 1 || limit > plan.maxConcurrency) throw new RangeError("Invalid claim limit");
    refreshReadiness(plan);
    const running = [...plan.parts.values()].filter((part) => part.state === "running").length;
    const available = Math.max(0, plan.maxConcurrency - running);
    const claimed = [];
    for (const part of plan.parts.values()) {
      if (claimed.length >= Math.min(limit, available)) break;
      if (part.state !== "ready") continue;
      part.state = "running";
      part.workerId = worker;
      claimed.push(publicPart(part));
      audit(plan, "part_claimed", worker, { partId: part.partId });
    }
    updatePlanState(plan);
    return claimed;
  }
  function submitResult(planId, partId, workerId, output, evidenceRef) {
    const plan = getPlan(planId), part = plan.parts.get(identifier(partId, "partId"));
    if (!part) throw new Error("Plan part not found");
    const worker = identifier(workerId, "workerId");
    if (part.state !== "running" || part.workerId !== worker) throw new Error("Only the assigned worker may submit a running part");
    if (!output || typeof output !== "object" || Array.isArray(output)) throw new TypeError("Output must be an object");
    const keys = Object.keys(output);
    if (!keys.length || keys.length > 100) throw new RangeError("Output must contain 1..100 fields");
    for (const key of keys) if (!OUTPUT_KEY.test(key)) throw new TypeError("output key must be a valid identifier");
    for (const required of part.requiredOutputs) if (!Object.prototype.hasOwnProperty.call(output, required)) throw new Error("Missing required output: " + required);
    part.output = Object.freeze({ ...output });
    part.evidenceRef = requiredText(evidenceRef, "evidenceRef", 500);
    part.state = "submitted";
    audit(plan, "part_submitted", worker, { partId: part.partId, evidenceRef: part.evidenceRef });
    updatePlanState(plan);
    return publicPart(part);
  }
  function verifyResult(planId, partId, verifierId, accepted, reason) {
    const plan = getPlan(planId), part = plan.parts.get(identifier(partId, "partId"));
    if (!part) throw new Error("Plan part not found");
    const verifier = identifier(verifierId, "verifierId");
    if (part.state !== "submitted") throw new Error("Part must be submitted before verification");
    if (verifier === part.workerId) throw new Error("Worker cannot independently verify own result");
    if (typeof accepted !== "boolean") throw new TypeError("Verification decision must be boolean");
    part.verifierId = verifier;
    part.state = accepted ? "accepted" : "rejected";
    part.reviewReason = requiredText(reason, "review reason", 1000);
    audit(plan, accepted ? "part_accepted" : "part_rejected", verifier, { partId: part.partId, reason: part.reviewReason });
    if (accepted) refreshReadiness(plan);
    updatePlanState(plan);
    return publicPart(part);
  }
  function merge(planId, actorId) {
    const plan = getPlan(planId), actor = identifier(actorId, "actorId");
    if (plan.state !== "review" || [...plan.parts.values()].some((part) => part.state !== "accepted")) {
      throw new Error("Every part must be independently accepted before merge");
    }
    const merged = {};
    for (const part of plan.parts.values()) {
      for (const [key, value] of Object.entries(part.output || {})) {
        if (Object.prototype.hasOwnProperty.call(merged, key)) throw new Error("Merge conflict on output key: " + key);
        merged[key] = value;
      }
    }
    plan.mergedResult = Object.freeze({
      planId: plan.planId,
      completedAt: stamp(),
      partCount: plan.parts.size,
      parts: Object.freeze([...plan.parts.values()].map((part) => Object.freeze({
        partId: part.partId, output: part.output, evidenceRef: part.evidenceRef, verifierId: part.verifierId
      }))),
      outputs: Object.freeze(merged)
    });
    plan.state = "completed";
    plan.updatedAt = stamp();
    audit(plan, "plan_merged", actor, { partCount: plan.parts.size });
    return plan.mergedResult;
  }
  function cancel(planId, actorId, reason) {
    const plan = getPlan(planId), actor = identifier(actorId, "actorId");
    if (plan.state === "completed") throw new Error("Completed plan cannot be cancelled");
    for (const part of plan.parts.values()) if (!["accepted", "rejected", "failed"].includes(part.state)) part.state = "cancelled";
    plan.state = "cancelled";
    plan.updatedAt = stamp();
    audit(plan, "plan_cancelled", actor, { reason: requiredText(reason, "reason", 500) });
    return getSnapshot(planId);
  }
  function exportPlanState(planId) {
    const plan = getPlan(planId);
    return Object.freeze({
      schemaVersion: 1,
      aggregateType: "parallel_plan",
      plan: {
        planId: plan.planId, title: plan.title, description: plan.description,
        createdBy: plan.createdBy, maxConcurrency: plan.maxConcurrency, maxParts: plan.maxParts,
        state: plan.state, parts: [...plan.parts.values()].map((part) => ({
          partId: part.partId, title: part.title, instruction: part.instruction,
          departmentId: part.departmentId, requiredCapabilities: [...part.requiredCapabilities],
          dependencies: [...part.dependencies], requiredOutputs: [...part.requiredOutputs],
          state: part.state, workerId: part.workerId, output: part.output ? { ...part.output } : null,
          evidenceRef: part.evidenceRef, verifierId: part.verifierId,
          createdAt: part.createdAt, ...(part.reviewReason ? { reviewReason: part.reviewReason } : {})
        })),
        audit: plan.audit.map((entry) => ({
          sequence: entry.sequence, type: entry.type, actorId: entry.actorId,
          at: entry.at, details: { ...entry.details }
        })),
        createdAt: plan.createdAt, updatedAt: plan.updatedAt,
        executionEnabled: false,
        mergedResult: plan.mergedResult ? JSON.parse(JSON.stringify(plan.mergedResult)) : null
      }
    });
  }
  function restorePlanState(snapshot) {
    if (!snapshot || typeof snapshot !== "object" || snapshot.schemaVersion !== 1 ||
        snapshot.aggregateType !== "parallel_plan" || !snapshot.plan || typeof snapshot.plan !== "object") {
      throw new TypeError("Unsupported parallel plan snapshot");
    }
    const dto = JSON.parse(JSON.stringify(snapshot));
    const plan = dto.plan;
    const planId = identifier(plan.planId, "planId");
    if (plans.has(planId)) throw new Error("Parallel work plan already exists");
    const title = requiredText(plan.title, "title", 180);
    const description = requiredText(plan.description, "description", 8000);
    const createdBy = identifier(plan.createdBy, "createdBy");
    if (!Number.isInteger(plan.maxConcurrency) || plan.maxConcurrency < 1 || plan.maxConcurrency > maxConcurrency ||
        !Number.isInteger(plan.maxParts) || plan.maxParts < 1 || plan.maxParts > maxParts ||
        !Array.isArray(plan.parts) || plan.parts.length !== plan.maxParts || plan.parts.length > maxParts) {
      throw new RangeError("Invalid parallel plan capacity or part count");
    }
    if (!PLAN_STATES.includes(plan.state) || plan.executionEnabled !== false) throw new Error("Invalid or unsafe parallel plan state");
    function validTimestamp(value, field) {
      if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
        throw new TypeError(field + " must be a canonical ISO timestamp");
      }
      return value;
    }
    validTimestamp(plan.createdAt, "createdAt");
    validTimestamp(plan.updatedAt, "updatedAt");
    const partMap = new Map();
    for (const raw of plan.parts) {
      const partId = identifier(raw.partId, "partId");
      if (partMap.has(partId)) throw new Error("Duplicate partId in snapshot");
      if (!PART_STATES.includes(raw.state)) throw new Error("Unknown part state in snapshot");
      const dependencies = raw.dependencies;
      const capabilities = raw.requiredCapabilities;
      const requiredOutputs = raw.requiredOutputs;
      if (!Array.isArray(dependencies) || !Array.isArray(capabilities) || !Array.isArray(requiredOutputs)) {
        throw new TypeError("Invalid parallel part arrays in snapshot");
      }
      const normalizedDependencies = dependencies.map((value) => identifier(value, "dependency"));
      if (new Set(normalizedDependencies).size !== normalizedDependencies.length) throw new Error("Duplicate dependency in snapshot");
      const normalizedCapabilities = capabilities.map((value) => {
        if (typeof value !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(value)) throw new TypeError("Invalid required capability in snapshot");
        return value;
      });
      if (new Set(normalizedCapabilities).size !== normalizedCapabilities.length || normalizedCapabilities.length > 20) {
        throw new Error("Invalid required capabilities in snapshot");
      }
      const normalizedOutputs = requiredOutputs.map((value) => {
        if (typeof value !== "string" || !OUTPUT_KEY.test(value)) throw new TypeError("Invalid required output in snapshot");
        return value;
      });
      if (raw.departmentId !== null) identifier(raw.departmentId, "departmentId");
      if (raw.workerId !== null) identifier(raw.workerId, "workerId");
      if (raw.verifierId !== null) identifier(raw.verifierId, "verifierId");
      if (raw.output !== null && (!raw.output || typeof raw.output !== "object" || Array.isArray(raw.output))) {
        throw new TypeError("Invalid part output in snapshot");
      }
      if (raw.output) {
        const keys = Object.keys(raw.output);
        if (!keys.length || keys.length > 100 || keys.some((key) => !OUTPUT_KEY.test(key))) throw new Error("Invalid output fields in snapshot");
        for (const value of Object.values(raw.output)) {
          if (typeof value === "function" || typeof value === "undefined" || typeof value === "bigint") throw new TypeError("Unsafe output value in snapshot");
        }
      }
      if (["running", "submitted", "accepted", "rejected"].includes(raw.state) && !raw.workerId) {
        throw new Error("Assigned worker is required for this part state");
      }
      if (["submitted", "accepted", "rejected"].includes(raw.state) && (!raw.output || !raw.evidenceRef)) {
        throw new Error("Submitted part must retain output and evidence");
      }
      if (raw.state === "accepted" && (!raw.verifierId || raw.verifierId === raw.workerId)) {
        throw new Error("Accepted part requires independent verifier");
      }
      if (raw.state === "accepted" && !raw.reviewReason) throw new Error("Accepted part must retain review reason");
      validTimestamp(raw.createdAt, "part.createdAt");
      partMap.set(partId, {
        partId, title: requiredText(raw.title, "part title", 180),
        instruction: requiredText(raw.instruction, "part instruction", 8000),
        departmentId: raw.departmentId === null ? null : raw.departmentId,
        requiredCapabilities: normalizedCapabilities,
        dependencies: normalizedDependencies,
        requiredOutputs: normalizedOutputs,
        state: raw.state,
        workerId: raw.workerId,
        output: raw.output ? Object.freeze({ ...raw.output }) : null,
        evidenceRef: raw.evidenceRef === null ? null : requiredText(raw.evidenceRef, "evidenceRef", 500),
        verifierId: raw.verifierId,
        createdAt: raw.createdAt,
        ...(raw.reviewReason ? { reviewReason: requiredText(raw.reviewReason, "reviewReason", 1000) } : {})
      });
    }
    for (const part of partMap.values()) {
      for (const dep of part.dependencies) if (!partMap.has(dep) || dep === part.partId) throw new Error("Invalid dependency reference in snapshot");
    }
    const visiting = new Set(), visited = new Set();
    function visit(partId) {
      if (visiting.has(partId)) throw new Error("Parallel plan dependency cycle detected in snapshot");
      if (visited.has(partId)) return;
      visiting.add(partId);
      for (const dep of partMap.get(partId).dependencies) visit(dep);
      visiting.delete(partId); visited.add(partId);
    }
    for (const partId of partMap.keys()) visit(partId);
    if (!Array.isArray(plan.audit)) throw new TypeError("Plan audit must be an array");
    const auditEntries = plan.audit.map((entry, index) => {
      if (!entry || entry.sequence !== index + 1) throw new Error("Audit sequence is not contiguous");
      const actorId = identifier(entry.actorId, "audit.actorId");
      const type = identifier(entry.type, "audit.type");
      validTimestamp(entry.at, "audit.at");
      if (!entry.details || typeof entry.details !== "object" || Array.isArray(entry.details)) throw new TypeError("Invalid audit details");
      return Object.freeze({ sequence: entry.sequence, type, actorId, at: entry.at, details: Object.freeze({ ...entry.details }) });
    });
    let mergedResult = null;
    if (plan.mergedResult !== null) {
      if (!plan.mergedResult || plan.state !== "completed" || partMap.size !== [...partMap.values()].filter((part) => part.state === "accepted").length) {
        throw new Error("Merged result does not match completed plan state");
      }
      mergedResult = Object.freeze(JSON.parse(JSON.stringify(plan.mergedResult)));
    }
    plans.set(planId, {
      planId, title, description, createdBy, maxConcurrency: plan.maxConcurrency,
      maxParts: plan.maxParts, state: plan.state, parts: partMap,
      audit: auditEntries, createdAt: plan.createdAt, updatedAt: plan.updatedAt,
      executionEnabled: false, mergedResult
    });
    return getSnapshot(planId);
  }
  function getSnapshot(planId) {
    const plan = getPlan(planId);
    return Object.freeze({
      planId: plan.planId, title: plan.title, description: plan.description,
      state: plan.state, maxConcurrency: plan.maxConcurrency, partCount: plan.parts.size,
      activeCount: [...plan.parts.values()].filter((part) => part.state === "running").length,
      readyCount: [...plan.parts.values()].filter((part) => part.state === "ready").length,
      acceptedCount: [...plan.parts.values()].filter((part) => part.state === "accepted").length,
      parts: Object.freeze([...plan.parts.values()].map(publicPart)),
      mergedResult: plan.mergedResult,
      updatedAt: plan.updatedAt,
      executionEnabled: false
    });
  }
  function getAuditLog(planId, afterSequence = 0) {
    const plan = getPlan(planId);
    if (!Number.isInteger(afterSequence) || afterSequence < 0) throw new RangeError("afterSequence must be non-negative");
    return plan.audit.filter((entry) => entry.sequence > afterSequence);
  }
  return Object.freeze({ createPlan, claimReady, submitResult, verifyResult, merge, cancel, getSnapshot, getAuditLog, exportPlanState, restorePlanState });
}
module.exports = { MAX_PARTS, MAX_CONCURRENCY, PLAN_STATES, PART_STATES, createParallelWorkRuntime };
