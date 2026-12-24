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

function isProviderAllowedByBudget(provider, env = process.env) {
  if (!isZeroCostMode(env)) return true;
  const name = String(typeof provider === "string" ? provider : provider?.name || "").trim().toLowerCase();
  if (name === "local") {
    const raw = String(env.IRHCF_LOCAL_LLM_BASE_URL || "").trim();
    const model = String(env.IRHCF_LOCAL_LLM_MODEL || "").trim();
    if (!raw || !model) return false;
    try {
      const endpoint = new URL(raw);
      if (isPrivateOrLoopbackHost(endpoint.hostname)) return true;
      // A self-hosted model may be exposed through an authenticated HTTPS
      // tunnel so Render can reach a device on the user's network. Require
      // an explicit opt-in and a bearer token; never treat arbitrary HTTPS
      // APIs as local/free by default.
      return endpoint.protocol === "https:" &&
        String(env.IRHCF_LOCAL_LLM_ALLOW_REMOTE_HTTPS || "").toLowerCase() === "true" &&
        Boolean(String(env.IRHCF_LOCAL_LLM_API_KEY || "").trim());
    } catch {
      return false;
    }
  }

  // Cloud providers are eligible only after an administrator explicitly
  // confirms the provider's free-tier terms and remaining quota. API-key
  // presence alone is never treated as proof of free usage.
  const prefix = `IRHCF_${name.toUpperCase()}_`;
  const declaredClass = String(
    typeof provider === "object" ? (provider.costClass || provider.cost_class || "") : ""
  ).trim().toLowerCase();
  const costClass = declaredClass || String(env[prefix + "COST_CLASS"] || "").trim().toLowerCase();
  const freeQuotaAvailable = typeof provider === "object"
    ? provider.freeQuotaAvailable === true
    : String(env[prefix + "FREE_QUOTA_AVAILABLE"] || "").toLowerCase() === "true";
  const termsVerified = typeof provider === "object"
    ? provider.termsVerified === true
    : String(env[prefix + "TERMS_VERIFIED"] || "").toLowerCase() === "true";
  return costClass === "free_quota" && freeQuotaAvailable && termsVerified;
}

module.exports = { isZeroCostMode, isPrivateOrLoopbackHost, isProviderAllowedByBudget };
