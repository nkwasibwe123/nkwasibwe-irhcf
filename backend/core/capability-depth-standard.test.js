"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { CAPABILITY_DOMAINS, QUALITY_DIMENSIONS, buildDeepAcceptancePlan, evaluateDeepEvidence } = require("./capability-depth-standard");

test("coverage taxonomy spans major software and digital capability domains", () => {
  assert.ok(CAPABILITY_DOMAINS.length >= 25);
  assert.ok(CAPABILITY_DOMAINS.includes("web_search"));
  assert.ok(CAPABILITY_DOMAINS.includes("ai_models"));
  assert.ok(CAPABILITY_DOMAINS.includes("mobile_apps"));
  assert.ok(CAPABILITY_DOMAINS.includes("security_privacy_identity"));
});

test("deep plan requires measurable goal and known domain", () => {
  assert.throws(() => buildDeepAcceptancePlan({ domain: "unknown", capability: "x", userGoal: "goal" }), { code: "CAPABILITY_DOMAIN_UNKNOWN" });
  assert.throws(() => buildDeepAcceptancePlan({ domain: "video_motion", capability: "editor" }));
  const plan = buildDeepAcceptancePlan({ domain: "video_motion", capability: "editor", userGoal: "Edit 1080p video with verified export" });
  assert.deepEqual(plan.qualityDimensions, [...QUALITY_DIMENSIONS]);
  assert.equal(plan.noUniversalSuperiorityClaim, true);
});

test("missing deep evidence blocks release instead of claiming superiority", () => {
  const plan = buildDeepAcceptancePlan({ domain: "web_search", capability: "research", userGoal: "Evidence-grounded search" });
  const result = evaluateDeepEvidence({ plan, evidence: [{ dimension: "correctness", passed: true }] });
  assert.equal(result.passed, false);
  assert.ok(result.missingDimensions.length > 0);
  assert.ok(result.blockers.includes("COMPARATIVE_BENCHMARK_NOT_PROVEN"));
});

test("complete evidence and reproducible comparative benchmark can pass", () => {
  const plan = buildDeepAcceptancePlan({ domain: "ai_agents", capability: "agent", userGoal: "Build reliable agent workflows" });
  const evidence = [
    ...plan.qualityDimensions.map(dimension => ({ dimension, passed: true })),
    { dimension: "comparative_benchmark", passed: true, sampleCount: 50 }
  ];
  const result = evaluateDeepEvidence({ plan, evidence });
  assert.equal(result.passed, true);
  assert.deepEqual(result.blockers, []);
});

test("benchmark with too few samples cannot substantiate release", () => {
  const plan = buildDeepAcceptancePlan({ domain: "software_engineering", capability: "builder", userGoal: "Build tested software" });
  const evidence = [
    ...plan.qualityDimensions.map(dimension => ({ dimension, passed: true })),
    { dimension: "comparative_benchmark", passed: true, sampleCount: 4 }
  ];
  assert.equal(evaluateDeepEvidence({ plan, evidence }).passed, false);
});
