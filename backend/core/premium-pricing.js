"use strict";

/**
 * Deterministic premium-task pricing primitives.
 *
 * Inputs and outputs are integer minor currency units. For RWF, callers
 * should pass whole RWF amounts. This module deliberately does not estimate
 * provider costs itself: a trusted metering adapter must supply the measured
 * or bounded serviceCostMinor value.
 */

const PERIOD_DAYS = Object.freeze({
  day: 1,
  week: 7,
  month: 30,
  year: 365
});

function positiveSafeInteger(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    const error = new Error(label + " must be a positive safe integer.");
    error.code = "INVALID_" + label.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
    throw error;
  }
  return number;
}

function quotePremiumTask({ serviceCostMinor, currency = "RWF", quoteId, pricingVersion = 1 } = {}) {
  const cost = positiveSafeInteger(serviceCostMinor, "service cost");
  const normalizedCurrency = String(currency || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
    throw new Error("A valid three-letter currency code is required.");
  }
  const version = positiveSafeInteger(pricingVersion, "pricing version");
  const total = cost * 5;
  if (!Number.isSafeInteger(total)) {
    throw new Error("Quoted amount exceeds the safe integer range.");
  }

  // 5x pricing makes the exact 80/20 split: 4x cost to the owner and 1x
  // cost to the service fund. All values remain integer minor units.
  const developerShareMinor = cost * 4;
  const serviceFundShareMinor = cost;
  if (!Number.isSafeInteger(developerShareMinor) || !Number.isSafeInteger(serviceFundShareMinor)) {
    throw new Error("Revenue allocation exceeds the safe integer range.");
  }

  return Object.freeze({
    quoteId: quoteId ? String(quoteId) : null,
    pricingVersion: version,
    currency: normalizedCurrency,
    serviceCostMinor: cost,
    multiplier: 5,
    totalPriceMinor: total,
    developerShareMinor,
    serviceFundShareMinor,
    allocationPercentages: Object.freeze({ developer: 80, serviceFund: 20 })
  });
}

function forecastPremiumSpend({ quote, expectedTasksPerDay } = {}) {
  if (!quote || !Number.isSafeInteger(quote.totalPriceMinor) || quote.totalPriceMinor < 1) {
    throw new Error("A valid premium quote is required.");
  }
  const tasksPerDay = Number(expectedTasksPerDay);
  if (!Number.isFinite(tasksPerDay) || tasksPerDay < 0) {
    throw new Error("Expected tasks per day must be a non-negative finite number.");
  }

  const result = {};
  for (const [period, days] of Object.entries(PERIOD_DAYS)) {
    const expectedTasks = tasksPerDay * days;
    result[period] = Object.freeze({
      expectedTasks,
      estimatedSpendMinor: Math.ceil(quote.totalPriceMinor * expectedTasks),
      estimatedDeveloperShareMinor: Math.round(Math.ceil(quote.totalPriceMinor * expectedTasks) * 0.8),
      estimatedServiceFundMinor: Math.ceil(quote.totalPriceMinor * expectedTasks) - Math.round(Math.ceil(quote.totalPriceMinor * expectedTasks) * 0.8),
      currency: quote.currency,
      estimateOnly: true
    });
  }
  return Object.freeze(result);
}

module.exports = { PERIOD_DAYS, quotePremiumTask, forecastPremiumSpend };
