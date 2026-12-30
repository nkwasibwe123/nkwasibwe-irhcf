"use strict";

const { createNInternetPerformancePolicy } = require("./n-internet-performance-policy");
const { createNInternetFailoverController } = require("./n-internet-failover-controller");

/**
 * Combines measured-link eligibility/ranking with hysteresis-based failover
 * recommendations. It does not execute network configuration changes.
 */
function createNInternetUplinkController(options = {}) {
  const performancePolicy = options.performancePolicy || createNInternetPerformancePolicy(options);
  const failoverController = options.failoverController || createNInternetFailoverController(options);
  if (!performancePolicy || typeof performancePolicy.evaluate !== "function") {
    throw new TypeError("performancePolicy.evaluate is required.");
  }
  if (!failoverController || typeof failoverController.observe !== "function" ||
      typeof failoverController.reset !== "function" || typeof failoverController.status !== "function") {
    throw new TypeError("A compatible failoverController is required.");
  }

  function observe(samples, policy = {}) {
    const performance = performancePolicy.evaluate(samples, policy);
    const failover = failoverController.observe(performance);
    return Object.freeze({
      mode: failover.activeGatewayId ? "UPLINK_CANDIDATE" : "LOCAL_ONLY",
      performance,
      failover,
      activeGatewayId: failover.activeGatewayId,
      forwardingMayBeEnabled: false,
      multipathMayBeEnabled: false,
      requiresDataPlaneAndEndToEndVerification: true
    });
  }

  return Object.freeze({
    observe,
    reset: () => failoverController.reset(),
    status: () => failoverController.status()
  });
}

module.exports = { createNInternetUplinkController };
