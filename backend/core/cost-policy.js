"use strict";

function isZeroCostMode(env = process.env) {
  const raw = env.IRHCF_ZERO_COST_MODE;
  if (raw === undefined || raw === null || String(raw).trim() === "") return true;
  return ["1", "true", "yes", "on"].includes(String(raw).trim().toLowerCase());
}

function isExplicitTrue(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\\[|\\]$/g, "");
  if (host === "localhost" || host === "::1" || host.endsWith(".localhost")) return true;
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10 || parts[0] === 127 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168);
}

function getProviderName(provider) {
  return String(typeof provider === "string" ? provider : provider?.name || "").trim().toLowerCase();
}

function getCostClass(provider, env) {
  const name = getProviderName(provider);
  const declared = typeof provider === "object"
    ? String(provider.costClass || provider.cost_class || "").trim().toLowerCase()
    : "";
  return declared || String(env[`IRHCF_${name.toUpperCase()}_COST_CLASS`] || "").trim().toLowerCase();
}

function isLocalEndpointAllowed(env) {
  const raw = String(env.IRHCF_LOCAL_LLM_BASE_URL || "").trim();
  const model = String(env.IRHCF_LOCAL_LLM_MODEL || "").trim();
  if (!raw || !model) return false;
  try {
    const endpoint = new URL(raw);
    if (isPrivateOrLoopbackHost(endpoint.hostname)) return true;
    return endpoint.protocol === "https:" &&
      isExplicitTrue(env.IRHCF_LOCAL_LLM_ALLOW_REMOTE_HTTPS) &&
      isExplicitTrue(env.IRHCF_LOCAL_LLM_ZERO_COST_CONFIRMED) &&
      Boolean(String(env.IRHCF_LOCAL_LLM_API_KEY || "").trim());
  } catch {
    return false;
  }
}

function isPaidUsageAuthorized(env = process.env) {
  const budgetRwf = Number(env.IRHCF_AI_MONTHLY_BUDGET_RWF);
  return !isZeroCostMode(env) &&
    isExplicitTrue(env.IRHCF_PAID_AI_ENABLED) &&
    Number.isSafeInteger(budgetRwf) &&
    budgetRwf > 0 &&
    isExplicitTrue(env.IRHCF_AI_SPEND_GUARD_READY);
}

function isProviderStrictlyZeroCost(provider, env = process.env) {
  const name = getProviderName(provider);
  if (!name) return false;
  if (name === "local") return isLocalEndpointAllowed(env);

  const costClass = getCostClass(provider, env);
  if (costClass !== "free_quota") return false;

  const freeQuotaAvailable = typeof provider === "object"
    ? provider.freeQuotaAvailable === true
    : isExplicitTrue(env[`IRHCF_${name.toUpperCase()}_FREE_QUOTA_AVAILABLE`]);
  const termsVerified = typeof provider === "object"
    ? provider.termsVerified === true
    : isExplicitTrue(env[`IRHCF_${name.toUpperCase()}_TERMS_VERIFIED`]);
  return freeQuotaAvailable && termsVerified;
}

function isProviderAllowedByBudget(provider, env = process.env) {
  const name = getProviderName(provider);
  if (!name) return false;

  // Local models never incur provider API charges, but their endpoint must
  // still be explicitly configured and constrained to a private/authenticated route.
  if (name === "local") return isLocalEndpointAllowed(env);

  const costClass = getCostClass(provider, env);
  const freeQuotaAvailable = typeof provider === "object"
    ? provider.freeQuotaAvailable === true
    : isExplicitTrue(env[`IRHCF_${name.toUpperCase()}_FREE_QUOTA_AVAILABLE`]);
  const termsVerified = typeof provider === "object"
    ? provider.termsVerified === true
    : isExplicitTrue(env[`IRHCF_${name.toUpperCase()}_TERMS_VERIFIED`]);

  // Free cloud quota remains eligible only with explicit quota and terms evidence.
  if (costClass === "free_quota") return freeQuotaAvailable && termsVerified;

  // Paid providers are fail-closed. Merely setting ZERO_COST_MODE=false or
  // having an API key must never enable billable requests. Paid use additionally
  // requires an explicit owner opt-in, a positive RWF cap, and a separately
  // verified spend guard. The spend guard is intentionally not enabled by this PR.
  if (costClass === "paid") return isPaidUsageAuthorized(env);

  // Unknown and unverified providers are never eligible.
  return false;
}

module.exports = {
  isZeroCostMode,
  isPrivateOrLoopbackHost,
  isProviderAllowedByBudget,
  isProviderStrictlyZeroCost,
  isPaidUsageAuthorized
};
