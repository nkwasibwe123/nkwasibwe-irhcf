"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetUplinkController } = require("./n-internet-uplink-controller");

const now = 1_800_000_000_000;
function sample(overrides = {}) {
  return {
    id: "fiber-1", backhaul: "fiber", costClass: "zero-cost",
    ownerApproved: true, probeState: "online", sampledAt: now,
    rttMs: 8, jitterMs: 2, lossPct: 0.1, downMbps: 900, upMbps: 400,
    ...overrides
  };
}

test("selects the best measured approved gateway and never enables forwarding", () => {
  const controller = createNInternetUplinkController({
    now: () => now, failureThreshold: 2
  });
  const result = controller.observe([
    sample({ id: "wifi-1", backhaul: "wifi", downMbps: 100 }),
    sample()
  ], { mode: "throughput" });
  assert.equal(result.activeGatewayId, "fiber-1");
  assert.deepEqual(result.performance.rankedGatewayIds, ["fiber-1", "wifi-1"]);
  assert.equal(result.mode, "UPLINK_CANDIDATE");
  assert.equal(result.forwardingMayBeEnabled, false);
  assert.equal(result.multipathMayBeEnabled, false);
});

test("requires repeated missing observations before switching to another eligible uplink", () => {
  const controller = createNInternetUplinkController({
    now: () => now, failureThreshold: 3
  });
  controller.observe([sample(), sample({ id: "wifi-1", backhaul: "wifi", downMbps: 100 })]);
  const wifi = sample({ id: "wifi-1", backhaul: "wifi", downMbps: 100 });
  const first = controller.observe([wifi]);
  const second = controller.observe([wifi]);
  const third = controller.observe([wifi]);
  assert.equal(first.activeGatewayId, "fiber-1");
  assert.equal(second.activeGatewayId, "fiber-1");
  assert.equal(third.activeGatewayId, "wifi-1");
  assert.equal(third.failover.changed, true);
  assert.equal(third.forwardingMayBeEnabled, false);
});

test("paid uplinks remain excluded until both policy and owner confirmation are present", () => {
  const controller = createNInternetUplinkController({ now: () => now });
  const paid = sample({ id: "5g-paid", backhaul: "cellular", costClass: "paid" });
  const blocked = controller.observe([paid], { allowPaidBackhaul: true });
  assert.equal(blocked.mode, "LOCAL_ONLY");
  const allowed = controller.observe([paid], {
    allowPaidBackhaul: true, ownerConfirmedPaidUsage: true
  });
  assert.equal(allowed.activeGatewayId, "5g-paid");
});

test("stale or unapproved gateway measurements result in LOCAL_ONLY", () => {
  const controller = createNInternetUplinkController({ now: () => now });
  const result = controller.observe([
    sample({ sampledAt: now - 60_000 }),
    sample({ id: "unapproved", ownerApproved: false })
  ]);
  assert.equal(result.mode, "LOCAL_ONLY");
  assert.equal(result.activeGatewayId, null);
  assert.equal(result.forwardingMayBeEnabled, false);
});

test("reset clears active selection and invalid samples fail closed", () => {
  const controller = createNInternetUplinkController({ now: () => now });
  controller.observe([sample()]);
  assert.equal(controller.status().activeGatewayId, "fiber-1");
  controller.reset();
  assert.equal(controller.status().activeGatewayId, null);
  assert.throws(() => controller.observe({}), TypeError);
});

test("rejects incompatible injected controllers", () => {
  assert.throws(() => createNInternetUplinkController({ performancePolicy: {} }), TypeError);
  assert.throws(() => createNInternetUplinkController({ failoverController: {} }), TypeError);
});
