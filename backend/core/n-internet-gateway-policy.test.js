"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetGatewayPolicy } = require("./n-internet-gateway-policy");

const NOW = Date.parse("2026-12-30T18:00:00.000Z");
const healthy = (overrides = {}) => ({
  id: "gw-main",
  backhaul: "fiber",
  costClass: "zero-cost",
  enabled: true,
  ownerApproved: true,
  probeState: "online",
  lastProbeAt: NOW - 1000,
  priority: 10,
  ...overrides
});

test("selects only owner-approved enabled gateways with a fresh successful probe", () => {
  const policy = createNInternetGatewayPolicy({ now: () => NOW });
  const result = policy.evaluate([
    healthy(),
    healthy({ id: "gw-unapproved", ownerApproved: false, priority: 0 }),
    healthy({ id: "gw-stale", lastProbeAt: NOW - 120000, priority: 1 }),
    healthy({ id: "gw-offline", probeState: "offline", priority: 2 }),
    healthy({ id: "gw-disabled", enabled: false, priority: 3 })
  ]);
  assert.equal(result.selectedGatewayId, "gw-main");
  assert.equal(result.forwardingMayBeEnabled, false);
  assert.equal(result.requiresSeparateDataPlaneVerification, true);
});

test("fails closed when no approved gateway is healthy", () => {
  const policy = createNInternetGatewayPolicy({ now: () => NOW });
  const result = policy.evaluate([healthy({ ownerApproved: false })]);
  assert.equal(result.mode, "LOCAL_ONLY");
  assert.equal(result.selectedGatewayId, null);
  assert.equal(result.forwardingMayBeEnabled, false);
});

test("paid backhaul requires both policy flag and explicit owner confirmation", () => {
  const policy = createNInternetGatewayPolicy({ now: () => NOW });
  const paid = healthy({ id: "gw-paid", costClass: "paid" });
  assert.equal(policy.evaluate([paid], { allowPaidBackhaul: true }).selectedGatewayId, null);
  assert.equal(policy.evaluate([paid], {
    allowPaidBackhaul: true,
    ownerConfirmedPaidUsage: true
  }).selectedGatewayId, "gw-paid");
});

test("chooses lowest numeric priority and stable id tie-break", () => {
  const policy = createNInternetGatewayPolicy({ now: () => NOW });
  const result = policy.evaluate([
    healthy({ id: "gw-z", priority: 5 }),
    healthy({ id: "gw-b", priority: 5 }),
    healthy({ id: "gw-a", priority: 8 })
  ]);
  assert.equal(result.selectedGatewayId, "gw-b");
});

test("rejects invalid input and unsafe freshness windows", () => {
  assert.throws(() => createNInternetGatewayPolicy({ maxProbeAgeMs: 0 }), RangeError);
  const policy = createNInternetGatewayPolicy({ now: () => NOW });
  assert.throws(() => policy.evaluate("not-an-array"), TypeError);
  const result = policy.evaluate([healthy({ id: "../unsafe" }), healthy({ backhaul: "unknown" })]);
  assert.equal(result.mode, "LOCAL_ONLY");
});

test("unknown cost is not treated as zero-cost, while paid approval is not inferred", () => {
  const policy = createNInternetGatewayPolicy({ now: () => NOW });
  assert.equal(policy.evaluate([healthy({ costClass: "unknown" })]).selectedGatewayId, "gw-main");
  assert.equal(policy.evaluate([healthy({ costClass: "paid" })]).selectedGatewayId, null);
});
