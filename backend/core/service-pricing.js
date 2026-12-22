"use strict";

/**
 * IRHCF service pricing policy.
 *
 * The user-facing price is five times the verified direct provider cost.
 * The collected gross is allocated 20% to service delivery/operations and
 * 80% to the developer. Amounts are integer minor currency units (e.g. RWF
 * whole francs, or cents for two-decimal currencies). The split is an
 * accounting allocation only; it never initiates a payout.
 */

const PRICE_MULTIPLIER = 5;
const SERVICE_SHARE_BPS = 2000;
const DEVELOPER_SHARE_BPS = 8000;

function assertMinorAmount(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    const error = new TypeError(label + " must be a non-negative safe integer in minor currency units.");
    error.code = "IRHCF_INVALID_MONEY_AMOUNT";
    throw error;
  }
}

function normalizeCurrency(value) {
  const currency = String(value || "RWF").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    const error = new TypeError("currency must be a three-letter ISO currency code.");
    error.code = "IRHCF_INVALID_CURRENCY";
    throw error;
  }
  return currency;
}

function calculateServicePrice({ providerCostMinor, currency = "RWF" } = {}) {
  assertMinorAmount(providerCostMinor, "providerCostMinor");
  if (providerCostMinor === 0) {
    const error = new RangeError("A billable service quote requires a positive provider cost.");
    error.code = "IRHCF_ZERO_PROVIDER_COST";
    throw error;
  }
  const userPriceMinor = providerCostMinor * PRICE_MULTIPLIER;
  assertMinorAmount(userPriceMinor, "calculated user price");
  const allocation = splitCollectedRevenue({ grossMinor: userPriceMinor, currency });
  return {
    currency: normalizeCurrency(currency),
    providerCostMinor,
    multiplier: PRICE_MULTIPLIER,
    userPriceMinor,
    allocation
  };
}

function splitCollectedRevenue({ grossMinor, currency = "RWF" } = {}) {
  assertMinorAmount(grossMinor, "grossMinor");
  // 20% is exactly one fifth; quotient/remainder avoids unsafe intermediate multiplication.
  const serviceMinor = Math.floor(grossMinor / 5) + (grossMinor % 5 >= 3 ? 1 : 0);
  const developerMinor = grossMinor - serviceMinor;
  return {
    currency: normalizeCurrency(currency),
    grossMinor,
    serviceShareBps: SERVICE_SHARE_BPS,
    developerShareBps: DEVELOPER_SHARE_BPS,
    serviceMinor,
    developerMinor,
    balanced: serviceMinor + developerMinor === grossMinor
  };
}

module.exports = {
  PRICE_MULTIPLIER,
  SERVICE_SHARE_BPS,
  DEVELOPER_SHARE_BPS,
  calculateServicePrice,
  splitCollectedRevenue
};
