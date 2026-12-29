"use strict";

const DEFAULT_CUSTOMER_PRICE_MULTIPLIER = 5;
const DEFAULT_DEVELOPER_SHARE_BPS = 8000;
const DEFAULT_PLATFORM_SHARE_BPS = 2000;
const MAX_SHARE_BPS = 10000;

function readInteger(value, fallback, min, max) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function getRevenuePolicy(env = process.env) {
  const multiplier = readInteger(env.IRHCF_CUSTOMER_PRICE_MULTIPLIER, DEFAULT_CUSTOMER_PRICE_MULTIPLIER, 1, 100);
  const developerShareBps = readInteger(env.IRHCF_DEVELOPER_SHARE_BPS, DEFAULT_DEVELOPER_SHARE_BPS, 0, MAX_SHARE_BPS);
  const platformShareBps = readInteger(env.IRHCF_PLATFORM_SHARE_BPS, DEFAULT_PLATFORM_SHARE_BPS, 0, MAX_SHARE_BPS);
  const zeroCostMode = String(env.IRHCF_ZERO_COST_MODE ?? "true").trim().toLowerCase() !== "false";
  const valid = multiplier !== null && developerShareBps !== null && platformShareBps !== null && developerShareBps + platformShareBps === MAX_SHARE_BPS;
  return Object.freeze({ valid, zeroCostMode, customerPriceMultiplier: valid ? multiplier : null, developerShareBps: valid ? developerShareBps : null, platformShareBps: valid ? platformShareBps : null, currencyMinorUnits: "integer" });
}

function calculateCustomerPrice(internalCostMinor, policy = getRevenuePolicy()) {
  if (!policy?.valid || !Number.isSafeInteger(internalCostMinor) || internalCostMinor < 0) return null;
  const priceMinor = BigInt(internalCostMinor) * BigInt(policy.customerPriceMultiplier);
  return priceMinor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(priceMinor) : null;
}

// Split the distributable amount after applicable taxes, refunds and payment-provider fees.
// The platform receives the rounding remainder so both shares reconcile exactly.
function calculateRevenueSplit(distributableMinor, policy = getRevenuePolicy()) {
  if (!policy?.valid || !Number.isSafeInteger(distributableMinor) || distributableMinor < 0) return null;
  const developerMinor = Number((BigInt(distributableMinor) * BigInt(policy.developerShareBps)) / 10000n);
  const platformMinor = distributableMinor - developerMinor;
  return Number.isSafeInteger(developerMinor) && Number.isSafeInteger(platformMinor) ? { developerMinor, platformMinor, totalMinor: distributableMinor } : null;
}

function assessInternalProvider(provider, policy = getRevenuePolicy()) {
  const name = String(provider?.name || "").trim().toLowerCase();
  if (!name) return { allowed: false, reason: "PROVIDER_ID_REQUIRED" };
  if (!policy?.valid) return { allowed: false, reason: "REVENUE_POLICY_INVALID" };
  if (!policy.zeroCostMode) return { allowed: true, reason: "OWNER_APPROVED_NON_ZERO_COST_MODE" };
  if (name === "local" && provider.configured === true && provider.available === true) return { allowed: true, reason: "VERIFIED_LOCAL_PROVIDER" };
  if (provider.pricing === "free_quota" && provider.quotaVerified === true && provider.termsVerified === true && Number.isFinite(provider.remainingQuota) && provider.remainingQuota > 0) return { allowed: true, reason: "VERIFIED_FREE_QUOTA" };
  return { allowed: false, reason: "ZERO_COST_POLICY_BLOCKED_PROVIDER" };
}

module.exports = { DEFAULT_CUSTOMER_PRICE_MULTIPLIER, DEFAULT_DEVELOPER_SHARE_BPS, DEFAULT_PLATFORM_SHARE_BPS, getRevenuePolicy, calculateCustomerPrice, calculateRevenueSplit, assessInternalProvider };
