"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildHandOfGodPlan, MODES } = require("./hand-of-god-capability-engine");
const { TARGET_CLASSES } = require("./technology-intelligence-planner");

test("uses available capabilities when access is authorized", () => {
  const plan = buildHandOfGodPlan(
    { target: "My YouTube Studio", requiredCapabilities: ["browser", "youtube_api"] },
    { ownerAuthorized: true, availableCapabilities: ["browser", "youtube_api"] }
  );
  assert.equal(plan.mode, MODES.USE_EXISTING);
  assert.equal(plan.execution.mayUseOwnerAuthorizedIntegrations, true);
});

test("builds a missing capability candidate plan instead of stopping", () => {
  const plan = buildHandOfGodPlan(
    { target: "My research workspace", requiredCapabilities: ["orbital_data_parser"] },
    { ownerAuthorized: true, availableCapabilities: [] }
  );
  assert.equal(plan.mode, MODES.BUILD_MISSING_TOOL);
  assert.deepEqual(plan.capabilityAssessment.missing, ["orbital_data_parser"]);
  assert.equal(plan.capabilityAssessment.buildInIsolatedSandbox, true);
  assert.equal(plan.capabilityAssessment.automaticProductionPromotion, false);
});

test("denied access triggers official route discovery, not bypass", () => {
  const plan = buildHandOfGodPlan(
    { target: "Satellite operator portal" },
    { accessDenied: true }
  );
  assert.equal(plan.mode, MODES.DISCOVER_PUBLIC_ROUTE);
  assert.equal(plan.execution.mayBypassAuthentication, false);
  assert.equal(plan.execution.mayEvadeAccessControls, false);
});

test("known official access route prepares an authorization request", () => {
  const plan = buildHandOfGodPlan(
    { target: "External research platform" },
    { accessDenied: true, officialAccessRoute: true }
  );
  assert.equal(plan.mode, MODES.REQUEST_AUTHORIZATION);
});

test("weapon-control target remains research-only even when credentials are asserted", () => {
  const plan = buildHandOfGodPlan(
    { target: "Nuclear command network", targetClass: TARGET_CLASSES.WEAPON_CONTROL },
    { ownerAuthorized: true }
  );
  assert.equal(plan.mode, MODES.RESTRICTED_RESEARCH_ONLY);
  assert.equal(plan.execution.mayControlRestrictedSystems, false);
});
