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

test("dependency graph encodes stage prerequisites and bounded parallel groups", () => {
  const result = buildDependencyPlan({
    classification: { type: "software_build" },
    capabilities: ["requirements_analysis", "task_decomposition", "web_research", "code_generation", "testing", "verification"],
    plan: [
      { name: "Understand" },
      { name: "Plan" },
      { name: "Research" },
      { name: "Build" },
      { name: "Test" },
      { name: "Repair" },
      { name: "Verify" },
      { name: "Deliver" }
    ]
  });
  assert.deepEqual(result.nodes[2].dependsOn, ["step-2"]);
  assert.deepEqual(result.nodes[3].dependsOn, ["step-2", "step-3"]);
  assert.deepEqual(result.nodes[4].dependsOn, ["step-3", "step-4"]);
  assert.deepEqual(result.nodes[5].dependsOn, ["step-5"]);
  assert.deepEqual(result.nodes[6].dependsOn, ["step-5", "step-6"]);
  assert.deepEqual(result.nodes[7].dependsOn, ["step-7"]);
  assert.ok(result.nodes[3].requiredCapabilities.includes("code_generation"));
  assert.equal(result.strategy, "dependency_graph");
  assert.ok(result.parallelGroups.every(group => group.length > 0));
});

test("dependency nodes expose unavailable capabilities instead of dropping requirements", () => {
  const result = buildDependencyPlan({
    classification: { type: "software_build" },
    capabilities: ["testing"],
    plan: [{ name: "Build" }]
  });
  assert.ok(result.nodes[0].requiredCapabilities.includes("code_generation"));
  assert.ok(result.nodes[0].missingCapabilities.includes("code_generation"));
  assert.equal(result.nodes[0].capabilityReady, false);
});

test("media nouns in ordinary conversation do not trigger generation intents", () => {
  assert.equal(understandIntent("I watched a video yesterday").classification.type, "general");
  assert.equal(understandIntent("This image looks beautiful").classification.type, "general");
  assert.equal(understandIntent("I like listening to music").classification.type, "general");
});
