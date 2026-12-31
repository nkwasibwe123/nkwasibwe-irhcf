"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { STATES, simulateNetwork } = require("./n-internet-network-simulator");

test("simulator defaults to lab-only with no live internet or quota", () => {
  const result = simulateNetwork();
  assert.equal(result.state, STATES.LAB_SIMULATION);
  assert.equal(result.synthetic, true);
  assert.equal(result.internetLive, false);
  assert.equal(result.radioTransmissionEnabled, false);
  assert.equal(result.forwardingEnabled, false);
  assert.equal(result.quotaGrantActivated, false);
  assert.equal(result.grantedQuotaBytes, 0);
});

test("healthy simulated satellite/core/RAN still cannot claim live service", () => {
  const result = simulateNetwork({
    uplink: { present: true, authenticated: true, healthy: true },
    core: { healthy: true },
    ran: { healthy: true, siteAuthorized: true, spectrumAuthorized: true },
    safety: { costApproved: true, regulatoryApproved: true, securityApproved: true },
    requestedQuotaBytes: 3000000000
  });
  assert.equal(result.state, STATES.CORE_READY);
  assert.equal(result.internetLive, false);
  assert.equal(result.radioTransmissionEnabled, false);
  assert.equal(result.forwardingEnabled, false);
  assert.equal(result.quotaGrantActivated, false);
  assert.equal(result.requestedQuotaBytes, 3000000000);
  assert.equal(result.grantedQuotaBytes, 0);
});

test("missing upstream fails closed", () => {
  const result = simulateNetwork({ core: { healthy: true }, ran: { healthy: true } });
  assert.equal(result.state, STATES.NO_UPLINK);
  assert.ok(result.blockers.includes("upstream_absent"));
});

test("unapproved spectrum/site remains blocked from radio readiness", () => {
  const result = simulateNetwork({
    uplink: { present: true, authenticated: true, healthy: true },
    core: { healthy: true },
    ran: { healthy: true, siteAuthorized: false, spectrumAuthorized: false }
  });
  assert.equal(result.state, STATES.RAN_AUTH_PENDING);
  assert.equal(result.topology.authorizedSite, false);
  assert.ok(result.blockers.includes("spectrum_not_authorized"));
});

test("security, regulatory, and cost gates fail closed", () => {
  const secure = simulateNetwork({ safety: { securityApproved: false, securityCheckRequested: true } });
  assert.equal(secure.state, STATES.SECURITY_BLOCKED);

  const regulatory = simulateNetwork({
    ran: { transmissionRequested: true },
    safety: { securityApproved: true, regulatoryApproved: false }
  });
  assert.equal(regulatory.state, STATES.REGULATORY_BLOCKED);

  const cost = simulateNetwork({
    uplink: { activationRequested: true },
    safety: { securityApproved: true, regulatoryApproved: true, costApproved: false }
  });
  assert.equal(cost.state, STATES.COST_BLOCKED);
});

test("invalid quota request is normalized to zero", () => {
  assert.equal(simulateNetwork({ requestedQuotaBytes: -1 }).requestedQuotaBytes, 0);
  assert.equal(simulateNetwork({ requestedQuotaBytes: Number.MAX_SAFE_INTEGER + 1 }).requestedQuotaBytes, 0);
});
