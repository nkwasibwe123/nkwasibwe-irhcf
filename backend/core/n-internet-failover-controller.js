"use strict";

const GATEWAY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function normalizeRankedIds(value) {
  if (!Array.isArray(value)) throw new TypeError("rankedGatewayIds must be an array.");
  const seen = new Set();
  const result = [];
  for (const id of value) {
    if (typeof id !== "string" || !GATEWAY_ID.test(id)) continue;
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

/**
 * Produces a failover recommendation only. It never changes OS routes,
 * firewall rules, NAT, tunnels, or packet forwarding.
 */
function createNInternetFailoverController(options = {}) {
  const failureThreshold = options.failureThreshold === undefined ? 3 : options.failureThreshold;
  if (!Number.isSafeInteger(failureThreshold) || failureThreshold < 1 || failureThreshold > 20) {
    throw new RangeError("failureThreshold must be an integer between 1 and 20.");
  }

  let activeGatewayId = null;
  let consecutiveMisses = 0;
  let observations = 0;

  function observe(evaluation) {
    if (!evaluation || typeof evaluation !== "object" || Array.isArray(evaluation)) {
      throw new TypeError("evaluation must be an object.");
    }
    const ranked = normalizeRankedIds(evaluation.rankedGatewayIds);
    observations += 1;

    if (activeGatewayId && ranked.includes(activeGatewayId)) {
      consecutiveMisses = 0;
      return Object.freeze({
        activeGatewayId,
        recommendedGatewayId: activeGatewayId,
        changed: false,
        pendingFailureCount: 0,
        failureThreshold,
        observations,
        forwardingMayBeEnabled: false,
        requiresDataPlaneAndEndToEndVerification: true,
        reason: "The active gateway remains eligible; retain it to avoid unnecessary route flapping."
      });
    }

    if (!activeGatewayId) {
      activeGatewayId = ranked[0] || null;
      consecutiveMisses = 0;
      return Object.freeze({
        activeGatewayId,
        recommendedGatewayId: activeGatewayId,
        changed: Boolean(activeGatewayId),
        pendingFailureCount: 0,
        failureThreshold,
        observations,
        forwardingMayBeEnabled: false,
        requiresDataPlaneAndEndToEndVerification: true,
        reason: activeGatewayId
          ? "Initial eligible gateway recommendation; data-plane verification is still required."
          : "No eligible gateway; remain LOCAL_ONLY."
      });
    }

    consecutiveMisses += 1;
    if (consecutiveMisses < failureThreshold) {
      return Object.freeze({
        activeGatewayId,
        recommendedGatewayId: activeGatewayId,
        changed: false,
        pendingFailureCount: consecutiveMisses,
        failureThreshold,
        observations,
        forwardingMayBeEnabled: false,
        requiresDataPlaneAndEndToEndVerification: true,
        reason: "Active gateway is temporarily absent from eligible measurements; hold current selection until the failure threshold is reached."
      });
    }

    const previousGatewayId = activeGatewayId;
    activeGatewayId = ranked[0] || null;
    consecutiveMisses = 0;
    return Object.freeze({
      activeGatewayId,
      previousGatewayId,
      recommendedGatewayId: activeGatewayId,
      changed: previousGatewayId !== activeGatewayId,
      pendingFailureCount: 0,
      failureThreshold,
      observations,
      forwardingMayBeEnabled: false,
      requiresDataPlaneAndEndToEndVerification: true,
      reason: activeGatewayId
        ? "Failover recommendation reached after consecutive missing eligibility observations; apply only after independent data-plane checks."
        : "No eligible alternate gateway; recommend LOCAL_ONLY and keep forwarding disabled."
    });
  }

  function reset() {
    activeGatewayId = null;
    consecutiveMisses = 0;
    observations = 0;
    return status();
  }

  function status() {
    return Object.freeze({
      activeGatewayId,
      consecutiveMisses,
      failureThreshold,
      observations,
      forwardingMayBeEnabled: false
    });
  }

  return Object.freeze({ observe, reset, status });
}

module.exports = { createNInternetFailoverController };
