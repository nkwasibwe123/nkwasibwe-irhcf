"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEPARTMENTS, matchDepartments, createWorkProposal, transitionProposal,
  scoreDepartmentEvidence, electAnnualLeader, SCORE_WEIGHTS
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
