"use strict";

const SUPPORTED_CURRENCIES = new Set(["RWF", "USD", "EUR", "GBP", "UGX", "KES", "TZS"]);
const OUTCOMES = new Set(["success", "failed", "pending"]);

function calculateAllocation(amountMinor) {
  const amount = Number(amountMinor);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new TypeError("Amount must be a positive safe integer in minor units.");
  }
  const developerShareMinor = Number((BigInt(amount) * 80n) / 100n);
  const serviceFundShareMinor = amount - developerShareMinor;
  return Object.freeze({
    totalMinor: amount,
    developerShareMinor,
    serviceFundShareMinor,
    developerPercent: 80,
    serviceFundPercent: 20
  });
}

function normalizeSimulation(input = {}) {
  const amountMinor = Number(input.amountMinor);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > 1_000_000_000_000) {
    throw new TypeError("Amount must be a positive safe integer not exceeding the sandbox limit.");
  }
  const currency = String(input.currency || "RWF").trim().toUpperCase();
  if (!SUPPORTED_CURRENCIES.has(currency)) throw new TypeError("Unsupported sandbox currency.");
  const outcome = String(input.outcome || "success").trim().toLowerCase();
  if (!OUTCOMES.has(outcome)) throw new TypeError("Unsupported sandbox outcome.");
  return Object.freeze({ amountMinor, currency, outcome, allocation: calculateAllocation(amountMinor) });
}

function isSimulatorEnabled(env = process.env) {
  return String(env.NODE_ENV || "development").toLowerCase() !== "production" &&
    String(env.IRHCF_PAY_SIMULATOR_ENABLED || "").toLowerCase() === "true";
}

module.exports = { SUPPORTED_CURRENCIES, OUTCOMES, calculateAllocation, normalizeSimulation, isSimulatorEnabled };
