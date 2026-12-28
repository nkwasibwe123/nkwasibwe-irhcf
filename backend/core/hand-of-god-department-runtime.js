"use strict";

/**
 * HAND OF GOD Department Runtime
 *
 * A deterministic, provider-neutral coordination core. It plans work and
 * evaluates evidence; it does not execute arbitrary code, grant permissions,
 * or override owner/security/cost policy.
 */

const DEPARTMENTS = Object.freeze([
  { id: "technology_creation", name: "Technology Creation", charter: "Invent and prototype new technology", capabilities: ["invention", "prototype", "technology_design"] },
  { id: "software_systems", name: "Software & Systems", charter: "Build and maintain software and operating systems", capabilities: ["software", "application", "api", "operating_system"] },
  { id: "intelligence_research", name: "Intelligence & Research", charter: "Research, evidence synthesis and knowledge", capabilities: ["research", "analysis", "knowledge"] },
  { id: "engineering_robotics", name: "Engineering & Robotics", charter: "Design physical systems, robotics and hardware", capabilities: ["engineering", "robotics", "hardware"] },
  { id: "cybersecurity", name: "Cybersecurity", charter: "Defensive security, assurance and authorized testing", capabilities: ["defensive_security", "security_review", "authorized_test"] },
  { id: "network_internet", name: "Network & Internet", charter: "Networking, private mesh and lawful connectivity", capabilities: ["networking", "private_mesh", "connectivity"] },
  { id: "science_discovery", name: "Science & Discovery", charter: "Scientific methods and reproducible discovery", capabilities: ["mathematics", "physics", "chemistry", "biology"] },
  { id: "digital_economy", name: "Digital Economy", charter: "Commerce, marketplace and accountable economics", capabilities: ["commerce", "marketplace", "economics"] },
  { id: "media_communication", name: "Media & Communication", charter: "Media production and communication services", capabilities: ["media", "audio", "video", "communication"] },
  { id: "cloud_infrastructure", name: "Cloud & Infrastructure", charter: "Compute, storage, hosting and infrastructure", capabilities: ["cloud", "storage", "compute", "hosting"] },
  { id: "education", name: "Education", charter: "Learning, teaching and assessment", capabilities: ["education", "training", "assessment"] },
  { id: "health_technology", name: "Health Technology", charter: "Health software and evidence-based health research", capabilities: ["health_software", "medical_research"] },
  { id: "governance_law", name: "Governance & Law", charter: "Policy, rights, compliance and accountability", capabilities: ["governance", "compliance", "privacy"] },
  { id: "evolution_quality", name: "Evolution & Quality", charter: "Evaluation, reliability and continuous improvement", capabilities: ["quality", "evaluation", "reliability"] }
]);

const DEPARTMENT_BY_ID = new Map(DEPARTMENTS.map((item) => [item.id, item]));
const TASK_STATES = Object.freeze(["proposed", "queued", "in_progress", "waiting_approval", "verified", "rejected", "failed"]);
const FORBIDDEN_CAPABILITIES = new Set([
  "credential_theft", "authentication_bypass", "covert_surveillance",
  "malware", "unauthorized_access", "security_disable", "data_exfiltration"
]);
const MAX_TASK_TITLE = 180;
const MAX_DESCRIPTION = 8000;

function cleanText(value, max, field) {
  if (typeof value !== "string") throw new TypeError(field + " must be a string");
  const text = value.trim();
  if (!text || text.length > max) throw new RangeError(field + " is empty or too long");
  return text;
}

function normalizeCapabilities(values) {
  if (!Array.isArray(values) || values.length === 0 || values.length > 20) {
    throw new TypeError("capabilities must contain 1 to 20 values");
  }
  const result = [...new Set(values.map((value) => cleanText(value, 64, "capability").toLowerCase()))];
  if (result.some((value) => FORBIDDEN_CAPABILITIES.has(value))) {
    const error = new Error("Prohibited capability rejected");
    error.code = "PROHIBITED_CAPABILITY";
    throw error;
  }
  return result;
}

function matchDepartments(capabilities) {
  const requested = normalizeCapabilities(capabilities);
  const matches = DEPARTMENTS.map((department) => ({
    departmentId: department.id,
    matchedCapabilities: department.capabilities.filter((capability) => requested.includes(capability))
  }))
    .filter((match) => match.matchedCapabilities.length > 0)
    .sort((a, b) => b.matchedCapabilities.length - a.matchedCapabilities.length ||
      a.departmentId.localeCompare(b.departmentId));
  if (matches.length === 0) throw new Error("No department can handle the requested capabilities");
  return matches;
}

function createWorkProposal(input, options = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("proposal must be an object");
  const title = cleanText(input.title, MAX_TASK_TITLE, "title");
  const description = cleanText(input.description, MAX_DESCRIPTION, "description");
  const capabilities = normalizeCapabilities(input.capabilities);
  const matches = matchDepartments(capabilities);
  const requestedDepartment = input.departmentId ? cleanText(input.departmentId, 80, "departmentId") : null;
  if (requestedDepartment && !DEPARTMENT_BY_ID.has(requestedDepartment)) throw new Error("Unknown department");
  const departmentId = requestedDepartment || matches[0]?.departmentId;
  if (!departmentId) throw new Error("No department can own this proposal");
  const now = typeof options.now === "function" ? options.now() : new Date().toISOString();
  if (!Number.isFinite(Date.parse(now))) throw new TypeError("now must return a valid ISO date");
  return Object.freeze({
    id: cleanText(input.id, 100, "id"),
    title,
    description,
    departmentId,
    collaboratingDepartments: matches.map((item) => item.departmentId).filter((id) => id !== departmentId),
    capabilities,
    requestedBy: cleanText(input.requestedBy, 160, "requestedBy"),
    state: "proposed",
    createdAt: new Date(now).toISOString(),
    approvalRequired: true,
    executionAllowed: false
  });
}

function transitionProposal(proposal, nextState, evidence = {}) {
  if (!proposal || typeof proposal !== "object") throw new TypeError("proposal is required");
  if (!TASK_STATES.includes(nextState)) throw new Error("Unknown task state");
  const allowed = {
    proposed: ["queued", "rejected"],
    queued: ["in_progress", "waiting_approval", "rejected", "failed"],
    in_progress: ["waiting_approval", "verified", "failed"],
    waiting_approval: ["queued", "rejected"],
    verified: [],
    rejected: [],
    failed: ["queued"]
  };
  if (!allowed[proposal.state]?.includes(nextState)) {
    const error = new Error("Invalid proposal transition: " + proposal.state + " -> " + nextState);
    error.code = "INVALID_TRANSITION";
    throw error;
  }
  if (nextState === "verified" && (!evidence || evidence.verified !== true || !evidence.verifierId)) {
    const error = new Error("Independent verification is required");
    error.code = "VERIFICATION_REQUIRED";
    throw error;
  }
  if (nextState === "in_progress" && evidence.approved !== true) {
    const error = new Error("Explicit execution approval is required");
    error.code = "APPROVAL_REQUIRED";
    throw error;
  }
  return Object.freeze({
    ...proposal,
    state: nextState,
    executionAllowed: false,
    updatedAt: new Date(evidence.now || Date.now()).toISOString(),
    verification: nextState === "verified" ? Object.freeze({
      verified: true,
      verifierId: cleanText(evidence.verifierId, 160, "verifierId"),
      evidenceRef: cleanText(evidence.evidenceRef, 500, "evidenceRef")
    }) : proposal.verification || null
  });
}

const SCORE_WEIGHTS = Object.freeze({
  reliability: 0.20,
  security: 0.20,
  user_value: 0.15,
  delivery: 0.15,
  interoperability: 0.10,
  efficiency: 0.10,
  maintainability: 0.10
});

function scoreDepartmentEvidence(departmentId, evidence, verifier) {
  if (!DEPARTMENT_BY_ID.has(departmentId)) throw new Error("Unknown department");
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) throw new TypeError("evidence is required");
  if (typeof verifier !== "function") throw new TypeError("independent verifier is required");
  const verified = verifier({ departmentId, evidence });
  if (!verified || verified.verified !== true || !verified.verifierId) {
    const error = new Error("Department evidence was not independently verified");
    error.code = "UNVERIFIED_EVIDENCE";
    throw error;
  }
  let score = 0;
  for (const [dimension, weight] of Object.entries(SCORE_WEIGHTS)) {
    const value = evidence[dimension];
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw new RangeError("Invalid score for " + dimension);
    }
    score += value * weight;
  }
  return Object.freeze({
    departmentId,
    score: Math.round(score * 100) / 100,
    verifierId: cleanText(verified.verifierId, 160, "verifierId"),
    evidenceRef: cleanText(verified.evidenceRef, 500, "evidenceRef")
  });
}

function electAnnualLeader(scores, options = {}) {
  if (!Array.isArray(scores) || scores.length !== DEPARTMENTS.length) {
    throw new Error("A complete evidence-backed score for every department is required");
  }
  const ids = new Set(scores.map((item) => item.departmentId));
  if (ids.size !== DEPARTMENTS.length || DEPARTMENTS.some((item) => !ids.has(item.id))) {
    throw new Error("Duplicate or missing department score");
  }
  for (const item of scores) {
    if (!Number.isFinite(item.score) || item.score < 0 || item.score > 100 ||
        typeof item.verifierId !== "string" || !item.verifierId.trim() ||
        typeof item.evidenceRef !== "string" || !item.evidenceRef.trim()) {
      throw new Error("Every election score must include bounded, independently verified evidence");
    }
  }
  const ranked = scores.slice().sort((a, b) => b.score - a.score || a.departmentId.localeCompare(b.departmentId));
  const year = Number(options.year);
  if (!Number.isInteger(year) || year < 2020 || year > 9999) throw new RangeError("A valid election year is required");
  return Object.freeze({
    year,
    winnerDepartmentId: ranked[0].departmentId,
    ranking: ranked.map((item, index) => Object.freeze({ rank: index + 1, departmentId: item.departmentId, score: item.score })),
    authorityGranted: "department_leadership_only",
    ownerAuthorityTransferred: false,
    securityPolicyOverridable: false
  });
}


function createDepartmentRuntime(options = {}) {
  const proposals = new Map();
  const audit = [];
  const now = typeof options.now === "function" ? options.now : () => new Date().toISOString();
  const maxProposals = Number.isInteger(options.maxProposals) ? options.maxProposals : 10000;

  function stamp() {
    const value = now();
    if (!Number.isFinite(Date.parse(value))) throw new TypeError("Clock must return a valid date");
    return new Date(value).toISOString();
  }
  function actor(value, field = "actorId") {
    return cleanText(value, 160, field);
  }
  function record(type, proposalId, actorId, details = {}) {
    audit.push(Object.freeze({
      sequence: audit.length + 1, type, proposalId, actorId,
      at: stamp(), details: Object.freeze({ ...details })
    }));
  }
  function createProposal(input = {}) {
    if (proposals.size >= maxProposals) throw new Error("Department proposal capacity reached");
    const proposal = createWorkProposal(input, { now: stamp });
    if (proposals.has(proposal.id)) throw new Error("Department proposal already exists");
    proposals.set(proposal.id, proposal);
    record("proposal_created", proposal.id, proposal.requestedBy, { departmentId: proposal.departmentId });
    return proposal;
  }
  function transition(id, nextState, actorId, evidence = {}) {
    const proposalId = cleanText(id, 100, "proposalId");
    const current = proposals.get(proposalId);
    if (!current) throw new Error("Department proposal not found");
    const next = transitionProposal(current, nextState, { ...evidence, now: stamp() });
    proposals.set(proposalId, next);
    record("proposal_state_changed", proposalId, actor(actorId), {
      from: current.state, to: nextState,
      approved: evidence.approved === true,
      verifierId: next.verification?.verifierId || null,
      evidenceRef: next.verification?.evidenceRef || null,
      approvalGrantId: evidence.approvalGrantId || null
    });
    return next;
  }
  function getProposal(id) {
    return proposals.get(cleanText(id, 100, "proposalId")) || null;
  }
  function listProposals(filter = {}) {
    return [...proposals.values()]
      .filter((proposal) => !filter.departmentId || proposal.departmentId === filter.departmentId)
      .filter((proposal) => !filter.state || proposal.state === filter.state)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }
  function getAuditLog(afterSequence = 0) {
    if (!Number.isInteger(afterSequence) || afterSequence < 0) throw new RangeError("afterSequence must be a non-negative integer");
    return audit.filter((entry) => entry.sequence > afterSequence);
  }
  function exportState() {
    return Object.freeze({
      schemaVersion: 1,
      aggregateType: "department_runtime",
      runtime: {
        proposals: [...proposals.values()].map((proposal) => ({
          ...proposal,
          collaboratingDepartments: [...proposal.collaboratingDepartments],
          capabilities: [...proposal.capabilities],
          verification: proposal.verification ? { ...proposal.verification } : null
        })),
        audit: audit.map((entry) => ({
          sequence: entry.sequence, type: entry.type, proposalId: entry.proposalId,
          actorId: entry.actorId, at: entry.at, details: { ...entry.details }
        }))
      }
    });
  }
  function restoreState(snapshot) {
    if (!snapshot || snapshot.schemaVersion !== 1 || snapshot.aggregateType !== "department_runtime" ||
        !snapshot.runtime || !Array.isArray(snapshot.runtime.proposals) || !Array.isArray(snapshot.runtime.audit)) {
      throw new TypeError("Unsupported department runtime snapshot");
    }
    if (proposals.size || audit.length) throw new Error("Department runtime must be empty before restore");
    const dto = JSON.parse(JSON.stringify(snapshot));
    if (dto.runtime.proposals.length > maxProposals || dto.runtime.audit.length > 1000000) {
      throw new RangeError("Department snapshot exceeds configured capacity");
    }
    function validTimestamp(value, field) {
      if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) ||
          new Date(value).toISOString() !== value) throw new TypeError(field + " must be a canonical ISO timestamp");
      return value;
    }
    const nextProposals = new Map();
    for (const raw of dto.runtime.proposals) {
      const id = cleanText(raw.id, 100, "proposal.id");
      if (nextProposals.has(id)) throw new Error("Duplicate department proposal in snapshot");
      const createdAt = validTimestamp(raw.createdAt, "proposal.createdAt");
      const updatedAt = validTimestamp(raw.updatedAt || raw.createdAt, "proposal.updatedAt");
      if (Date.parse(updatedAt) < Date.parse(createdAt)) throw new Error("Proposal updatedAt precedes createdAt");
      const base = createWorkProposal({
        id, title: raw.title, description: raw.description, departmentId: raw.departmentId,
        capabilities: raw.capabilities, requestedBy: raw.requestedBy
      }, { now: () => createdAt });
      if (!TASK_STATES.includes(raw.state) || raw.approvalRequired !== true || raw.executionAllowed !== false) {
        throw new Error("Invalid or unsafe department proposal state");
      }
      const expectedCollaborators = base.collaboratingDepartments;
      if (!Array.isArray(raw.collaboratingDepartments) ||
          JSON.stringify(raw.collaboratingDepartments) !== JSON.stringify(expectedCollaborators)) {
        throw new Error("Department proposal collaboration routing does not match capabilities");
      }
      let verification = null;
      if (raw.state === "verified") {
        if (!raw.verification || raw.verification.verified !== true) throw new Error("Verified proposal must retain verification evidence");
        verification = Object.freeze({
          verified: true,
          verifierId: cleanText(raw.verification.verifierId, 160, "verifierId"),
          evidenceRef: cleanText(raw.verification.evidenceRef, 500, "evidenceRef")
        });
      } else if (raw.verification !== null && raw.verification !== undefined) {
        throw new Error("Unverified proposal cannot carry a verification result");
      }
      nextProposals.set(id, Object.freeze({
        ...base, state: raw.state, createdAt, updatedAt,
        approvalRequired: true, executionAllowed: false, verification
      }));
    }
    const nextAudit = dto.runtime.audit.map((entry, index) => {
      if (!entry || entry.sequence !== index + 1) throw new Error("Department audit sequence is not contiguous");
      const proposalId = cleanText(entry.proposalId, 100, "audit.proposalId");
      if (!nextProposals.has(proposalId)) throw new Error("Department audit references unknown proposal");
      const actorId = actor(entry.actorId, "audit.actorId");
      const type = cleanText(entry.type, 100, "audit.type");
      const at = validTimestamp(entry.at, "audit.at");
      if (!entry.details || typeof entry.details !== "object" || Array.isArray(entry.details)) {
        throw new TypeError("Invalid department audit details");
      }
      return Object.freeze({
        sequence: entry.sequence, type, proposalId, actorId, at,
        details: Object.freeze({ ...entry.details })
      });
    });
    for (const [id, proposal] of nextProposals) proposals.set(id, proposal);
    audit.push(...nextAudit);
    return Object.freeze({ proposalCount: proposals.size, auditCount: audit.length });
  }

  return Object.freeze({ createProposal, transition, getProposal, listProposals, getAuditLog, exportState, restoreState });
}

module.exports = {
  DEPARTMENTS,
  TASK_STATES,
  SCORE_WEIGHTS,
  matchDepartments,
  createWorkProposal,
  transitionProposal,
  scoreDepartmentEvidence,
  electAnnualLeader,
  createDepartmentRuntime
};
