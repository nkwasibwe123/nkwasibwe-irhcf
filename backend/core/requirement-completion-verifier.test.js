"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { verifyRequirementCoverage } = require("./requirement-completion-verifier");

const manifest = { requirements: [
  { id: "REQ-001", sourceSegment: "Build a dashboard" },
  { id: "REQ-002", sourceSegment: "Add login" }
] };

test("accepts only complete evidence-backed coverage of every requirement", () => {
  const result = verifyRequirementCoverage(manifest, { requirementCoverage: [
    { id: "REQ-001", status: "IMPLEMENTED", evidence: "Dashboard files and UI test passed." },
    { id: "REQ-002", status: "IMPLEMENTED", evidence: "Login route and auth tests passed." }
  ] });
  assert.equal(result.verified, true);
  assert.equal(result.summary.required, 2);
});

test("rejects missing, blocked, or evidence-free requirements", () => {
  const result = verifyRequirementCoverage(manifest, { requirementCoverage: [
    { id: "REQ-001", status: "IMPLEMENTED", evidence: "Dashboard generated." },
    { id: "REQ-002", status: "BLOCKED", evidence: "No identity provider configured." }
  ] });
  assert.equal(result.verified, false);
  assert.deepEqual(result.summary.blocked.map(item => item.id), ["REQ-002"]);
});

test("fails closed when no structured coverage is supplied", () => {
  const result = verifyRequirementCoverage(manifest, { response: "Everything is complete." });
  assert.equal(result.verified, false);
  assert.deepEqual(result.missing, ["REQ-001", "REQ-002"]);
});

test("rejects empty evidence and detects unexpected requirement IDs", () => {
  const result = verifyRequirementCoverage(manifest, { requirementCoverage: [
    { id: "REQ-001", status: "IMPLEMENTED", evidence: "" },
    { id: "REQ-002", status: "IMPLEMENTED", evidence: "Auth test passed." },
    { id: "REQ-999", status: "IMPLEMENTED", evidence: "Unrelated." }
  ] });
  assert.equal(result.verified, false);
  assert.deepEqual(result.summary.invalidEvidence, ["REQ-001"]);
  assert.deepEqual(result.summary.unexpected, ["REQ-999"]);
});


test("rejects extra and duplicate coverage records even when required items pass", () => {
  const complete = [
    { id: "REQ-001", status: "IMPLEMENTED", evidence: "Dashboard test passed." },
    { id: "REQ-002", status: "IMPLEMENTED", evidence: "Authentication test passed." }
  ];
  const extra = verifyRequirementCoverage(manifest, {
    requirementCoverage: [...complete, { id: "REQ-999", status: "IMPLEMENTED", evidence: "Unrequested." }]
  });
  assert.equal(extra.verified, false);
  assert.deepEqual(extra.summary.unexpected, ["REQ-999"]);
  const duplicate = verifyRequirementCoverage(manifest, {
    requirementCoverage: [...complete, complete[0]]
  });
  assert.equal(duplicate.verified, false);
  assert.deepEqual(duplicate.summary.duplicateIds, ["REQ-001"]);
});
