"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { understandIntent, buildDependencyPlan } = require("./intent-understanding");

test("understands Kinyarwanda and English task intents", () => {
  assert.equal(understandIntent("Nkorera website yuzuye").classification.type, "software_build");
  assert.equal(understandIntent("Shakisha amakuru kuri renewable energy").classification.type, "research");
  assert.equal(understandIntent("Create a short video").classification.type, "video");
  assert.equal(understandIntent("Debug this API error").classification.type, "software_engineering");
});

test("preserves general conversation when there is no clear task intent", () => {
  assert.equal(understandIntent("Muraho, amakuru?").classification.type, "general");
});

test("detects constraints and high-impact actions without authorizing them", () => {
  const result = understandIntent("Please publish this and send money today, no cost");
  assert.ok(result.riskFlags.includes("financial"));
  assert.ok(result.riskFlags.includes("external_publication"));
  assert.ok(result.constraints.includes("time_sensitive"));
  assert.ok(result.constraints.includes("zero_cost"));
});

test("dependency plan is ordered, explicit and fail-closed", () => {
  const result = buildDependencyPlan({
    classification: { type: "software_build" },
    capabilities: ["code_generation"],
    plan: [{ name: "Inspect" }, { name: "Authorized Action", action: "Transfer funds" }, { name: "Verify" }],
    riskFlags: ["financial"]
  });
  assert.deepEqual(result.nodes[2].dependsOn, ["step-2"]);
  assert.equal(result.policy.requireHumanApprovalForHighImpact, true);
  assert.equal(result.policy.paidProviderFallbackAllowed, false);
  assert.equal(result.nodes[1].execution.requiresHumanApproval, true);
  assert.equal(result.nodes[1].execution.retry.maxAttempts, 1);
  assert.equal(result.nodes[2].verification.evidenceRequired, true);
});

test("media nouns in ordinary conversation do not trigger generation intents", () => {
  assert.equal(understandIntent("I watched a video yesterday").classification.type, "general");
  assert.equal(understandIntent("This image looks beautiful").classification.type, "general");
  assert.equal(understandIntent("I like listening to music").classification.type, "general");
});
