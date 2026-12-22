"use strict";

function isZeroCostMode(env = process.env) {
  const raw = env.IRHCF_ZERO_COST_MODE;
  if (raw === undefined || raw === null || String(raw).trim() === "") return true;
  return ["1", "true", "yes", "on"].includes(String(raw).trim().toLowerCase());
}

function isProviderAllowedByBudget(provider, env = process.env) {
  if (!isZeroCostMode(env)) return true;
  const name = String(typeof provider === "string" ? provider : provider?.name || "").trim().toLowerCase();
  if (name === "local") {
    return Boolean(String(env.IRHCF_LOCAL_LLM_BASE_URL || "").trim() && String(env.IRHCF_LOCAL_LLM_MODEL || "").trim());
  }
  const costClass = String(provider?.costClass || provider?.cost_class || "").trim().toLowerCase();
  if (costClass === "free_quota") {
    return provider?.freeQuotaAvailable === true && provider?.termsVerified === true;
  }
  return false;
}

module.exports = { isZeroCostMode, isProviderAllowedByBudget };
