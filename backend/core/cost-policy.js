"use strict";

function isZeroCostMode(env = process.env) {
  const raw = env.IRHCF_ZERO_COST_MODE;
  if (raw === undefined || raw === null || String(raw).trim() === "") return true;
  return ["1", "true", "yes", "on"].includes(String(raw).trim().toLowerCase());
}

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || host.endsWith(".localhost")) return true;
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10 || parts[0] === 127 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168);
}

function isExplicitCloudflareQuickTunnel(rawUrl, env = process.env) {
  if (String(env.IRHCF_LOCAL_LLM_ALLOW_PUBLIC_TUNNEL || "").trim().toLowerCase() !== "true") return false;
  if (String(env.IRHCF_LOCAL_LLM_API_KEY || "").trim().length < 32) return false;
  try {
    const endpoint = new URL(String(rawUrl || "").trim());
    return endpoint.protocol === "https:" &&
      endpoint.port === "" &&
      !endpoint.username && !endpoint.password &&
      !endpoint.search && !endpoint.hash &&
      endpoint.hostname.toLowerCase().endsWith(".trycloudflare.com");
  } catch {
    return false;
  }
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
      return isPrivateOrLoopbackHost(endpoint.hostname) || isExplicitCloudflareQuickTunnel(raw, env);
    } catch {
      return false;
    }
  }
  const costClass = String(provider?.costClass || provider?.cost_class || "").trim().toLowerCase();
  if (costClass === "free_quota") {
    return provider?.freeQuotaAvailable === true && provider?.termsVerified === true;
  }
  return false;
}

module.exports = {
  isZeroCostMode,
  isPrivateOrLoopbackHost,
  isExplicitCloudflareQuickTunnel,
  isProviderAllowedByBudget
};
