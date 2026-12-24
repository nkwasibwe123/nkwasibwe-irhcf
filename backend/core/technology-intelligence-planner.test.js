"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ACCESS_STATES,
  TARGET_CLASSES,
  normalizeTarget,
  classifyAccess,
  buildTechnologyIntelligencePlan
} = require("./technology-intelligence-planner");

test("normalizes technology targets and rejects empty names", () => {
  assert.equal(normalizeTarget({ name: "  Earth observation API " }).name, "Earth observation API");
  assert.throws(() => normalizeTarget({ name: " " }), { code: "HOG_TARGET_REQUIRED" });
});

test("classifies public and owner-authorized access", () => {
  assert.equal(classifyAccess({ isPublic: true }), ACCESS_STATES.PUBLIC);
  assert.equal(classifyAccess({ ownerAuthorized: true }), ACCESS_STATES.OWNER_AUTHORIZED);
});

test("denied access leads to official access request and safe alternatives", () => {
  const plan = buildTechnologyIntelligencePlan(
    { name: "Satellite operator portal", targetClass: TARGET_CLASSES.SATELLITE_INFORMATION },
    { accessDenied: true }
  );
  assert.equal(plan.accessState, ACCESS_STATES.ACCESS_REQUEST_REQUIRED);
  assert.equal(plan.canIntegrate, false);
  assert.equal(plan.canIssueOperationalCommands, false);
  assert.ok(plan.steps.some(step => step.id === "request-access"));
  assert.ok(plan.alternatives.length > 0);
});

test("weapon-control targets remain restricted to non-operational research", () => {
  const plan = buildTechnologyIntelligencePlan(
    { name: "Strategic weapons command network", targetClass: TARGET_CLASSES.WEAPON_CONTROL },
    { ownerAuthorized: true }
  );
  assert.equal(plan.accessState, ACCESS_STATES.RESTRICTED_CONTROL);
  assert.equal(plan.canResearch, true);
  assert.equal(plan.canIntegrate, false);
  assert.equal(plan.canIssueOperationalCommands, false);
  assert.ok(plan.steps.some(step => step.id === "safety-analysis"));
  assert.ok(plan.steps.some(step => step.id === "control" && step.status === "BLOCKED"));
});

test("personal account operations require an official owner-authorized flow", () => {
  const plan = buildTechnologyIntelligencePlan(
    { name: "YouTube Studio", targetClass: TARGET_CLASSES.PERSONAL_ACCOUNT },
    { accessDenied: true }
  );
  assert.equal(plan.canIntegrate, false);
  assert.ok(plan.alternatives.some(item => item.includes("OAuth")));
});
