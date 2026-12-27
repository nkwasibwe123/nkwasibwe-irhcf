"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEPARTMENTS, matchDepartments, createWorkProposal, transitionProposal,
  scoreDepartmentEvidence, electAnnualLeader, SCORE_WEIGHTS, createDepartmentRuntime
} = require("./hand-of-god-department-runtime");

test("registers fourteen distinct departments with bounded charters", () => {
  assert.equal(DEPARTMENTS.length, 14);
  assert.equal(new Set(DEPARTMENTS.map((item) => item.id)).size, 14);
  assert.ok(DEPARTMENTS.every((item) => item.charter && item.capabilities.length));
});

test("routes a multi-discipline proposal to a lead department and collaborators", () => {
  const matches = matchDepartments(["software", "research", "defensive_security"]);
  assert.deepEqual(matches.map((item) => item.departmentId), [
    "cybersecurity", "intelligence_research", "software_systems"
  ]);
  const proposal = createWorkProposal({
    id: "proposal-1", title: "Build a secure research workspace",
    description: "Design a secure, auditable research workspace.",
    capabilities: ["software", "research", "defensive_security"],
    requestedBy: "owner-account"
  }, { now: () => "2026-12-27T10:00:00.000Z" });
  assert.equal(proposal.departmentId, "cybersecurity");
  assert.equal(proposal.approvalRequired, true);
  assert.equal(proposal.executionAllowed, false);
  assert.equal(proposal.collaboratingDepartments.length, 2);
});

test("rejects unknown and prohibited capabilities", () => {
  assert.throws(() => matchDepartments(["credential_theft"]), { code: "PROHIBITED_CAPABILITY" });
  assert.throws(() => matchDepartments(["made_up_capability"]), /No department/);
});

test("requires explicit approval before work can enter progress", () => {
  const proposal = createWorkProposal({
    id: "p2", title: "Prototype a new editor", description: "Build a small editor prototype.",
    capabilities: ["prototype"], requestedBy: "owner"
  });
  const queued = transitionProposal(proposal, "queued");
  assert.throws(() => transitionProposal(queued, "in_progress"), { code: "APPROVAL_REQUIRED" });
  assert.equal(transitionProposal(queued, "in_progress", { approved: true }).executionAllowed, false);
});

test("verification requires an independent verifier and evidence reference", () => {
  const proposal = createWorkProposal({
    id: "p3", title: "Research a hypothesis", description: "Prepare a reproducible research note.",
    capabilities: ["research"], requestedBy: "owner"
  });
  const running = transitionProposal(transitionProposal(proposal, "queued"), "in_progress", { approved: true });
  assert.throws(() => transitionProposal(running, "verified", { verified: true }), { code: "VERIFICATION_REQUIRED" });
  const verified = transitionProposal(running, "verified", {
    verified: true, verifierId: "independent-reviewer", evidenceRef: "evidence://report/123"
  });
  assert.equal(verified.state, "verified");
  assert.equal(verified.verification.verifierId, "independent-reviewer");
});

test("rejects invalid state transitions", () => {
  const proposal = createWorkProposal({
    id: "p4", title: "Write a lesson", description: "Prepare a short lesson.",
    capabilities: ["education"], requestedBy: "owner"
  });
  assert.throws(() => transitionProposal(proposal, "verified"), { code: "INVALID_TRANSITION" });
});

test("scores departments only with independently verified bounded evidence", () => {
  const evidence = Object.fromEntries(Object.keys(SCORE_WEIGHTS).map((key) => [key, 80]));
  assert.throws(() => scoreDepartmentEvidence("education", evidence, () => ({ verified: false })), {
    code: "UNVERIFIED_EVIDENCE"
  });
  const score = scoreDepartmentEvidence("education", evidence, () => ({
    verified: true, verifierId: "reviewer-1", evidenceRef: "audit://education/2026"
  }));
  assert.equal(score.score, 80);
  assert.throws(() => scoreDepartmentEvidence("education", { ...evidence, security: 101 },
    () => ({ verified: true, verifierId: "r", evidenceRef: "e" })), /Invalid score/);
});

test("annual election requires all departments and cannot transfer owner authority", () => {
  const scores = DEPARTMENTS.map((item, index) => ({
    departmentId: item.id, score: 100 - index,
    verifierId: "reviewer-" + index, evidenceRef: "audit://department/" + item.id
  }));
  assert.throws(() => electAnnualLeader(scores.slice(1), { year: 2026 }), /every department/);
  assert.throws(() => electAnnualLeader(scores.map(({ departmentId, score }) => ({ departmentId, score })), { year: 2026 }), /independently verified evidence/);
  const election = electAnnualLeader(scores, { year: 2026 });
  assert.equal(election.winnerDepartmentId, DEPARTMENTS[0].id);
  assert.equal(election.ranking.length, 14);
  assert.equal(election.ownerAuthorityTransferred, false);
  assert.equal(election.securityPolicyOverridable, false);
});


test("department registry exports and restores proposals, approvals and independent verification", () => {
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 27, 10, 0, tick++)).toISOString();
  const source = createDepartmentRuntime({ now });
  source.createProposal({
    id: "proposal-durable", title: "Secure research platform",
    description: "Build a secure and auditable research environment.",
    capabilities: ["software", "research"], requestedBy: "owner"
  });
  source.transition("proposal-durable", "queued", "owner");
  source.transition("proposal-durable", "in_progress", "owner", { approved: true, approvalGrantId: "grant-dept" });
  source.transition("proposal-durable", "verified", "reviewer", {
    verified: true, verifierId: "independent-reviewer", evidenceRef: "evidence://proposal"
  });
  const dto = source.exportState();
  assert.equal(dto.schemaVersion, 1);
  assert.equal(dto.aggregateType, "department_runtime");
  const restored = createDepartmentRuntime({ now });
  assert.deepEqual(restored.restoreState(dto), { proposalCount: 1, auditCount: 4 });
  assert.equal(restored.getProposal("proposal-durable").state, "verified");
  assert.equal(restored.getProposal("proposal-durable").executionAllowed, false);
  assert.equal(restored.getProposal("proposal-durable").verification.verifierId, "independent-reviewer");
  assert.equal(restored.getAuditLog().length, 4);
 assert.equal(restored.getAuditLog().find(entry=>entry.details.to==="in_progress").details.approvalGrantId,"grant-dept");
});

test("department snapshot rejects unsafe states and altered collaboration routing without partial restore", () => {
  const source = createDepartmentRuntime();
  source.createProposal({
    id: "proposal-safe", title: "Research", description: "Research safely.",
    capabilities: ["research"], requestedBy: "owner"
  });
  const dto = source.exportState();
  const unsafe = structuredClone(dto);
  unsafe.runtime.proposals[0].executionAllowed = true;
  const target = createDepartmentRuntime();
  assert.throws(() => target.restoreState(unsafe), /unsafe department proposal state/);
  assert.equal(target.listProposals().length, 0);
  const forged = structuredClone(dto);
  forged.runtime.proposals[0].collaboratingDepartments = ["governance_law"];
  assert.throws(() => createDepartmentRuntime().restoreState(forged), /routing does not match/);
});

test("department snapshot rejects unsupported versions, audit gaps and duplicate restore", () => {
  const source = createDepartmentRuntime();
  source.createProposal({
    id: "proposal-one", title: "One", description: "One proposal.",
    capabilities: ["education"], requestedBy: "owner"
  });
  const dto = source.exportState();
  const badVersion = structuredClone(dto);
  badVersion.schemaVersion = 2;
  assert.throws(() => createDepartmentRuntime().restoreState(badVersion), /Unsupported/);
  const badAudit = structuredClone(dto);
  badAudit.runtime.audit[0].sequence = 2;
  assert.throws(() => createDepartmentRuntime().restoreState(badAudit), /sequence is not contiguous/);
  const restored = createDepartmentRuntime();
  restored.restoreState(dto);
  assert.throws(() => restored.restoreState(dto), /must be empty before restore/);
});
