"use strict";

function isZeroCostMode(env = process.env) {
  const raw = env.IRHCF_ZERO_COST_MODE;
  if (raw === undefined || raw === null || String(raw).trim() === "") return true;
  return ["1", "true", "yes", "on"].includes(String(raw).trim().toLowerCase());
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

function getExternalProviderBudgetConfig(name, env = process.env) {
  const providerName = String(name || "").trim().toUpperCase();
  if (!["OPENAI", "GEMINI", "GROQ"].includes(providerName)) {
    return { costClass: "unknown", freeQuotaAvailable: false, termsVerified: false };
  }
  const freeQuotaAvailable =
    String(env[`IRHCF_${providerName}_FREE_QUOTA_AVAILABLE`] || "").trim().toLowerCase() === "true";
  const termsVerified =
    String(env[`IRHCF_${providerName}_TERMS_VERIFIED`] || "").trim().toLowerCase() === "true";
  return {
    costClass: freeQuotaAvailable && termsVerified ? "free_quota" : "unknown",
    freeQuotaAvailable,
    termsVerified
  };
}

function isProviderAllowedByBudget(provider, env = process.env) {
  if (!isZeroCostMode(env)) return true;
  const name = String(typeof provider === "string" ? provider : provider?.name || "").trim().toLowerCase();
  if (name === "local") {
    const raw = String(env.IRHCF_LOCAL_LLM_BASE_URL || "").trim();
    const model = String(env.IRHCF_LOCAL_LLM_MODEL || "").trim();
    if (!raw || !model) return false;
    try {
      const endpoint = new URL(raw);
      return isPrivateOrLoopbackHost(endpoint.hostname);
    } catch {
      return false;
    }
  }
  const declaredCostClass = String(provider?.costClass || provider?.cost_class || "").trim().toLowerCase();
  const externalBudget = declaredCostClass
    ? null
    : getExternalProviderBudgetConfig(name, env);
  const costClass = declaredCostClass || externalBudget?.costClass || "";
  if (costClass === "free_quota") {
    return (provider?.freeQuotaAvailable === true || externalBudget?.freeQuotaAvailable === true) &&
      (provider?.termsVerified === true || externalBudget?.termsVerified === true);
  }
  return false;
}

module.exports = { isZeroCostMode, isPrivateOrLoopbackHost, isProviderAllowedByBudget, getExternalProviderBudgetConfig };
