"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildReasoningFrame, assessReasoningFrame } = require("./reasoning-frame");

test("reasoning frame separates explicit inputs from unknowns and assumptions", () => {
  const frame = buildReasoningFrame({
    task: "Build a secure website with no cost",
    classification: { type: "software_build", confidence: 0.9 },
    constraints: ["zero_cost"],
    riskFlags: ["production_change"],
    capabilities: ["code_generation"]
  });
  assert.equal(frame.executionAuthorized, false);
  assert.equal(frame.completionClaimAllowed, false);
  assert.deepEqual(frame.assumptions, []);
  assert.ok(frame.unknowns.length >= 1);
  assert.ok(frame.stopConditions.some(item => item.includes("owner approval")));
  assert.equal(frame.objective.type, "software_build");
});

test("reasoning frame fails closed until every evidence gate passes", () => {
  const frame = buildReasoningFrame({ task: "Research a topic" });
  const blocked = assessReasoningFrame(frame, { requirementsClear: true });
  assert.equal(blocked.ready, false);
  assert.deepEqual(blocked.failedGates, ["G2", "G3", "G4"]);
  const passed = assessReasoningFrame(frame, {
    requirementsClear: true,
    capabilitiesVerified: true,
    policyAndCostApproved: true,
    independentVerification: true
  });
  assert.equal(passed.ready, true);
  assert.deepEqual(passed.failedGates, []);
});

test("invalid reasoning frames are rejected", () => {
  assert.equal(assessReasoningFrame(null).status, "invalid_frame");
});
