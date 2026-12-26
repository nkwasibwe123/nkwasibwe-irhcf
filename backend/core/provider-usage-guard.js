"use strict";

/**
 * Fail-closed guard for every direct provider invocation.
 * It deliberately delegates eligibility to the shared cost policy.
 */
function createProviderUsageGuard(providerState, isProviderAllowedByBudget) {
  if (!providerState || typeof providerState !== "object") {
    throw new TypeError("Provider state is required.");
  }
  if (typeof isProviderAllowedByBudget !== "function") {
    throw new TypeError("Provider eligibility policy is required.");
  }
  return function assertProviderUsageAllowed(providerName) {
    const name = String(providerName || "").trim().toLowerCase();
    const provider = providerState[name];
    if (!name || !provider || !isProviderAllowedByBudget(provider)) {
      const error = new Error("Provider is not eligible under the current verified usage and budget policy.");
      error.code = "AI_PROVIDER_BLOCKED_BY_BUDGET";
      error.provider = name || null;
      throw error;
    }
    return true;
  };
}

module.exports = { createProviderUsageGuard };
