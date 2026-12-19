"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCapabilityAudit } = require("./capability-audit");

const desired = [
  { name: "working", category: "core", userValue: 5 },
  { name: "not_registered", category: "media", userValue: 4 }
];

test("reports registered capabilities as unverified without runtime evidence", () => {
  const audit = buildCapabilityAudit({
    desired,
    registry: [{ name: "working", enabled: true, version: "1.0.0" }]
  });
  assert.equal(audit.summary.total, 2);
  assert.equal(audit.summary.unverified, 1);
  assert.equal(audit.summary.missing, 1);
  assert.equal(audit.claims.runtimeHealthVerified, false);
  assert.equal(audit.claims.productionMutation, false);
});

test("reports healthy only when explicit runtime evidence passes", () => {
  const audit = buildCapabilityAudit({
    desired: [desired[0]],
    registry: [{ name: "working", enabled: true }],
    runtimeEvidence: [{
      name: "working", verified: true, healthy: true,
      checkedAt: "2026-12-19T00:00:00.000Z"
    }]
  });
  assert.equal(audit.summary.noGap, 1);
  assert.equal(audit.claims.runtimeHealthVerified, true);
});

test("distinguishes disabled registration from absent registration", () => {
  const audit = buildCapabilityAudit({
    desired: [desired[0]],
    registry: [{ name: "working", enabled: false }]
  });
  assert.equal(audit.gaps[0].coverage, "partial");
  assert.equal(audit.gaps[0].gapType, "UNVERIFIED_CAPABILITY");
});

test("does not mutate supplied registry or desired catalog", () => {
  const registry = [{ name: "working", enabled: true }];
  const desiredCopy = structuredClone(desired);
  const registryCopy = structuredClone(registry);
  buildCapabilityAudit({ desired, registry });
  assert.deepEqual(desired, desiredCopy);
  assert.deepEqual(registry, registryCopy);
});
