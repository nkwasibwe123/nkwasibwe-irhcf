"use strict";

const REQUIRED_TRUE = Object.freeze([
  "providerAuthenticated",
  "terminalOnline",
  "uplinkHealthy",
  "gatewayReachable",
  "coreHealthy",
  "ranHealthy",
  "siteAuthorized",
  "spectrumAuthorized",
  "meterReconciled",
  "costApproved",
  "regulatoryApproved",
  "securityApproved"
]);

function evaluateGatewayReadiness(evidence, { now = Date.now(), maxAgeMs = 60_000 } = {}) {
  const input = evidence && typeof evidence === "object" && !Array.isArray(evidence) ? evidence : {};
  const blockers = [];
  for (const key of REQUIRED_TRUE) {
    if (input[key] !== true) blockers.push(key.toUpperCase() + "_NOT_VERIFIED");
  }
  if (input.emergencyStopActive !== false) blockers.push("EMERGENCY_STOP_NOT_CONFIRMED_CLEAR");

  const observedAtMs = Date.parse(input.observedAt || "");
  const ageMs = Number.isFinite(observedAtMs) ? now - observedAtMs : Infinity;
  if (!Number.isFinite(observedAtMs) || ageMs < 0 || ageMs > maxAgeMs) {
    blockers.push("EVIDENCE_MISSING_STALE_OR_FROM_FUTURE");
  }

  const ready = blockers.length === 0;
  return Object.freeze({
    state: ready ? "READINESS_EVIDENCE_COMPLETE" : "BLOCKED",
    readinessEvidenceComplete: ready,
    blockers: Object.freeze(blockers),
    evidenceObservedAt: Number.isFinite(observedAtMs) ? new Date(observedAtMs).toISOString() : null,
    evidenceMaxAgeMs: maxAgeMs,
    internetLive: false,
    networkForwardingActive: false,
    radioTransmissionEnabled: false,
    quotaGrantActivated: false,
    note: "This is a fail-closed evidence gate only. It does not configure a gateway, authenticate a provider, transmit RF, route packets, or activate service."
  });
}

module.exports = { REQUIRED_TRUE, evaluateGatewayReadiness };
