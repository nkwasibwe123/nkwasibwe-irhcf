"use strict";

// Deterministic, software-only topology simulator. It never opens sockets,
// configures routes, controls radios, or grants real subscriber quota.
const STATES = Object.freeze({
  LAB_SIMULATION: "LAB_SIMULATION",
  NO_UPLINK: "NO_UPLINK",
  UPLINK_READY: "UPLINK_READY",
  CORE_READY: "CORE_READY",
  RAN_AUTH_PENDING: "RAN_AUTH_PENDING",
  SITE_AUTHORIZED: "SITE_AUTHORIZED",
  SERVICE_ACTIVE: "SERVICE_ACTIVE",
  COST_BLOCKED: "COST_BLOCKED",
  REGULATORY_BLOCKED: "REGULATORY_BLOCKED",
  SECURITY_BLOCKED: "SECURITY_BLOCKED"
});

function isTrue(value) { return value === true; }

function simulateNetwork(input = {}) {
  const uplink = input.uplink || {};
  const core = input.core || {};
  const ran = input.ran || {};
  const safety = input.safety || {};
  const synthetic = true;
  const blockers = [];

  if (!isTrue(safety.costApproved)) blockers.push("cost_not_approved");
  if (!isTrue(safety.regulatoryApproved)) blockers.push("regulatory_not_approved");
  if (!isTrue(safety.securityApproved)) blockers.push("security_not_approved");
  if (!isTrue(uplink.present)) blockers.push("upstream_absent");
  if (!isTrue(uplink.authenticated)) blockers.push("upstream_not_authenticated");
  if (!isTrue(uplink.healthy)) blockers.push("upstream_unhealthy");
  if (!isTrue(core.healthy)) blockers.push("core_unhealthy");
  if (!isTrue(ran.healthy)) blockers.push("ran_unhealthy");
  if (!isTrue(ran.siteAuthorized)) blockers.push("radio_site_not_authorized");
  if (!isTrue(ran.spectrumAuthorized)) blockers.push("spectrum_not_authorized");

  let state = STATES.LAB_SIMULATION;
  if (Object.keys(input).length === 0) {
    state = STATES.LAB_SIMULATION;
  } else if (!isTrue(safety.securityApproved) && (isTrue(safety.securityCheckRequested) || isTrue(uplink.activationRequested) || isTrue(ran.transmissionRequested))) state = STATES.SECURITY_BLOCKED;
  else if (!isTrue(safety.regulatoryApproved) && isTrue(ran.transmissionRequested)) state = STATES.REGULATORY_BLOCKED;
  else if (!isTrue(safety.costApproved) && isTrue(uplink.activationRequested)) state = STATES.COST_BLOCKED;
  else if (!isTrue(uplink.present) || !isTrue(uplink.authenticated) || !isTrue(uplink.healthy)) state = STATES.NO_UPLINK;
  else if (!isTrue(core.healthy)) state = STATES.UPLINK_READY;
  else if (!isTrue(ran.siteAuthorized) || !isTrue(ran.spectrumAuthorized)) state = STATES.RAN_AUTH_PENDING;
  else if (!isTrue(ran.healthy)) state = STATES.SITE_AUTHORIZED;
  else state = STATES.CORE_READY;

  // This simulator deliberately cannot assert SERVICE_ACTIVE. Only live,
  // independently verified field acceptance can do that outside this module.
  const requestedQuotaBytes = Number.isSafeInteger(input.requestedQuotaBytes) && input.requestedQuotaBytes > 0
    ? input.requestedQuotaBytes : 0;

  return Object.freeze({
    state,
    synthetic,
    internetLive: false,
    radioTransmissionEnabled: false,
    forwardingEnabled: false,
    quotaGrantActivated: false,
    requestedQuotaBytes,
    grantedQuotaBytes: 0,
    blockers: Object.freeze(blockers),
    topology: Object.freeze({
      satelliteBackhaul: isTrue(uplink.present) ? "SIMULATED_PRESENT" : "ABSENT",
      packetCore: isTrue(core.healthy) ? "SIMULATED_HEALTHY" : "UNAVAILABLE",
      ran: isTrue(ran.healthy) ? "SIMULATED_HEALTHY" : "UNAVAILABLE",
      authorizedSite: isTrue(ran.siteAuthorized) && isTrue(ran.spectrumAuthorized)
    })
  });
}

module.exports = { STATES, simulateNetwork };
