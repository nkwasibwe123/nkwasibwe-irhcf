"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { REQUIRED_TRUE, evaluateGatewayReadiness } = require("./n-internet-gateway-readiness");

function completeEvidence(now = Date.parse("2026-12-31T10:00:00.000Z")) {
  return Object.fromEntries([
    ...REQUIRED_TRUE.map(key => [key, true]),
    ["emergencyStopActive", false],
    ["observedAt", new Date(now).toISOString()]
  ]);
}

test("gateway readiness requires every independent evidence item and never activates forwarding", () => {
  const report = evaluateGatewayReadiness(completeEvidence(), { now: Date.parse("2026-12-31T10:00:30.000Z") });
  assert.equal(report.state, "READINESS_EVIDENCE_COMPLETE");
  assert.equal(report.readinessEvidenceComplete, true);
  assert.deepEqual(report.blockers, []);
  assert.equal(report.internetLive, false);
  assert.equal(report.networkForwardingActive, false);
  assert.equal(report.radioTransmissionEnabled, false);
  assert.equal(report.quotaGrantActivated, false);
});

test("missing, stale, future, or false evidence blocks gateway readiness", () => {
  const now = Date.parse("2026-12-31T10:00:00.000Z");
  const missing = evaluateGatewayReadiness(null, { now });
  assert.equal(missing.state, "BLOCKED");
  assert.ok(missing.blockers.includes("PROVIDERAUTHENTICATED_NOT_VERIFIED"));
  const stale = evaluateGatewayReadiness(completeEvidence(now - 60_001), { now });
  assert.ok(stale.blockers.includes("EVIDENCE_MISSING_STALE_OR_FROM_FUTURE"));
  const future = evaluateGatewayReadiness(completeEvidence(now + 1), { now });
  assert.ok(future.blockers.includes("EVIDENCE_MISSING_STALE_OR_FROM_FUTURE"));
  const unsafe = completeEvidence(now);
  unsafe.spectrumAuthorized = false;
  unsafe.emergencyStopActive = true;
  const blocked = evaluateGatewayReadiness(unsafe, { now });
  assert.ok(blocked.blockers.includes("SPECTRUMAUTHORIZED_NOT_VERIFIED"));
  assert.ok(blocked.blockers.includes("EMERGENCY_STOP_NOT_CONFIRMED_CLEAR"));
});
