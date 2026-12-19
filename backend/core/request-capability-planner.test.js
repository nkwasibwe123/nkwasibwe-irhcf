"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyRequestedCapabilities, buildRequestCapabilityPlan } = require("./request-capability-planner");

test("quickly classifies multi-capability software requests", () => {
  const result = classifyRequestedCapabilities("Build a website, test it, fix bugs and deploy it");
  assert.ok(result.includes("code_generation"));
  assert.ok(result.includes("testing"));
  assert.ok(result.includes("debugging"));
  assert.ok(result.includes("deployment"));
});

test("uses existing enabled registrations when available", () => {
  const plan = buildRequestCapabilityPlan({
    task: "Build a website",
    registry: [{ name: "code_generation", enabled: true }]
  });
  assert.equal(plan.requiredCapabilities.find(x => x.name === "code_generation").state, "REUSE_CANDIDATE");
  assert.equal(plan.buildPlan.required, false);
});

test("marks disabled or partially declared capabilities for verification", () => {
  const plan = buildRequestCapabilityPlan({
    task: "Research and build a website",
    registry: [{ name: "web_research", enabled: false }]
  });
  assert.ok(plan.verificationRequired.includes("web_research"));
});

test("creates an isolated build plan for missing capabilities without production mutation", () => {
  const plan = buildRequestCapabilityPlan({ task: "Create an advanced video editing application" });
  assert.equal(plan.executionStrategy, "BUILD_MISSING_MODULE_IN_ISOLATED_WORKSPACE");
  assert.equal(plan.buildPlan.required, true);
  assert.equal(plan.buildPlan.productionMutationAllowed, false);
});

test("detects sensitive and external side-effect requests for approval gates", () => {
  const plan = buildRequestCapabilityPlan({ task: "Publish this website using my API key" });
  assert.equal(plan.risk, "critical");
  assert.equal(plan.approvalGates.credentials, true);
  assert.equal(plan.approvalGates.externalActions, true);
});

test("rejects empty tasks and preserves user text boundaries", () => {
  assert.throws(() => buildRequestCapabilityPlan({ task: " " }), /required/);
  const task = "x".repeat(110000);
  const plan = buildRequestCapabilityPlan({ task });
  assert.equal(plan.userTaskPreserved, true);
  assert.deepEqual(plan.requiredCapabilities, [{ name: "reasoning", category: "core", declaredAvailable: true, registered: false, enabled: false, state: "VERIFY_OR_COMPOSE" }]);
});
