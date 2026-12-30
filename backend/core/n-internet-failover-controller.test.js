"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetFailoverController } = require("./n-internet-failover-controller");

test("initially recommends the highest-ranked eligible gateway without enabling forwarding", () => {
  const controller = createNInternetFailoverController();
  const result = controller.observe({ rankedGatewayIds: ["fiber-1", "wifi-1"] });
  assert.equal(result.activeGatewayId, "fiber-1");
  assert.equal(result.changed, true);
  assert.equal(result.forwardingMayBeEnabled, false);
  assert.equal(result.requiresDataPlaneAndEndToEndVerification, true);
});

test("retains a healthy active gateway even when another gateway ranks higher", () => {
  const controller = createNInternetFailoverController();
  controller.observe({ rankedGatewayIds: ["wifi-1", "fiber-1"] });
  const result = controller.observe({ rankedGatewayIds: ["fiber-1", "wifi-1"] });
  assert.equal(result.activeGatewayId, "wifi-1");
  assert.equal(result.changed, false);
  assert.equal(result.pendingFailureCount, 0);
});

test("fails over only after the configured number of consecutive missing observations", () => {
  const controller = createNInternetFailoverController({ failureThreshold: 3 });
  controller.observe({ rankedGatewayIds: ["fiber-1", "wifi-1"] });
  assert.equal(controller.observe({ rankedGatewayIds: ["wifi-1"] }).activeGatewayId, "fiber-1");
  assert.equal(controller.status().consecutiveMisses, 1);
  assert.equal(controller.observe({ rankedGatewayIds: ["wifi-1"] }).activeGatewayId, "fiber-1");
  const result = controller.observe({ rankedGatewayIds: ["wifi-1"] });
  assert.equal(result.activeGatewayId, "wifi-1");
  assert.equal(result.previousGatewayId, "fiber-1");
  assert.equal(result.changed, true);
  assert.equal(result.forwardingMayBeEnabled, false);
});

test("returns to LOCAL_ONLY after threshold when no eligible alternate exists", () => {
  const controller = createNInternetFailoverController({ failureThreshold: 2 });
  controller.observe({ rankedGatewayIds: ["fiber-1"] });
  controller.observe({ rankedGatewayIds: [] });
  const result = controller.observe({ rankedGatewayIds: [] });
  assert.equal(result.activeGatewayId, null);
  assert.equal(result.changed, true);
  assert.equal(result.forwardingMayBeEnabled, false);
});

test("deduplicates and ignores malformed IDs, and reset clears state", () => {
  const controller = createNInternetFailoverController();
  const result = controller.observe({ rankedGatewayIds: ["wifi-1", "wifi-1", "../bad", 7] });
  assert.equal(result.activeGatewayId, "wifi-1");
  controller.reset();
  assert.equal(controller.status().activeGatewayId, null);
  assert.equal(controller.status().observations, 0);
});

test("rejects invalid configuration and observation shapes", () => {
  assert.throws(() => createNInternetFailoverController({ failureThreshold: 0 }), RangeError);
  const controller = createNInternetFailoverController();
  assert.throws(() => controller.observe([]), TypeError);
  assert.throws(() => controller.observe({}), TypeError);
});
