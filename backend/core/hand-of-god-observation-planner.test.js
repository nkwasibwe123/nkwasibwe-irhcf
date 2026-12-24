"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SOURCE_TYPES, planObservation } = require("./hand-of-god-observation-planner");

test("owner CCTV requires explicit authorization", () => {
  const plan = planObservation({ target: "Owner warehouse", sourceType: SOURCE_TYPES.OWNER_CCTV }, {});
  assert.equal(plan.canView, false);
  assert.equal(plan.liveAvailability, "AUTHORIZATION_REQUIRED");
  assert.equal(plan.mayAccessPrivateCameraWithoutAuthorization, false);
});

test("authorized CCTV may be connected but feed availability remains unverified", () => {
  const plan = planObservation({ target: "Owner shop", sourceType: SOURCE_TYPES.OWNER_CCTV }, { authorized: true });
  assert.equal(plan.canView, true);
  assert.equal(plan.liveAvailability, "FEED_DEPENDENT");
});

test("public satellite imagery is not falsely described as live video", () => {
  const plan = planObservation({ target: "Kigali", sourceType: SOURCE_TYPES.PUBLIC_SATELLITE_IMAGERY });
  assert.equal(plan.canView, true);
  assert.equal(plan.liveAvailability, "NOT_LIVE_IMAGERY");
  assert.ok(plan.requirements.includes("capture timestamp and spatial resolution"));
});

test("live satellite is provider and authorization dependent", () => {
  const denied = planObservation({ target: "Area X", sourceType: SOURCE_TYPES.PROVIDER_LIVE_SATELLITE });
  const allowed = planObservation({ target: "Area X", sourceType: SOURCE_TYPES.PROVIDER_LIVE_SATELLITE }, { authorized: true });
  assert.equal(denied.liveAvailability, "AUTHORIZATION_REQUIRED");
  assert.equal(allowed.liveAvailability, "PROVIDER_DEPENDENT");
});

test("missing observation target is rejected", () => {
  assert.throws(() => planObservation({}), { code: "HOG_OBSERVATION_TARGET_REQUIRED" });
});
