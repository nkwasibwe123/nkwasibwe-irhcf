"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { quotePremiumTask, forecastPremiumSpend } = require("./premium-pricing");

test("premium quote multiplies service cost by five and allocates 80/20", () => {
  const quote = quotePremiumTask({ serviceCostMinor: 1000, currency: "RWF", quoteId: "q-1" });
  assert.equal(quote.totalPriceMinor, 5000);
  assert.equal(quote.developerShareMinor, 4000);
  assert.equal(quote.serviceFundShareMinor, 1000);
  assert.equal(quote.developerShareMinor + quote.serviceFundShareMinor, quote.totalPriceMinor);
  assert.equal(quote.quoteId, "q-1");
});

test("quote rejects invalid costs, currencies, and unsafe totals", () => {
  assert.throws(() => quotePremiumTask({ serviceCostMinor: 0 }));
  assert.throws(() => quotePremiumTask({ serviceCostMinor: -1 }));
  assert.throws(() => quotePremiumTask({ serviceCostMinor: 100, currency: "R" }));
  assert.throws(() => quotePremiumTask({ serviceCostMinor: Number.MAX_SAFE_INTEGER }));
});

test("forecasts daily, weekly, monthly, and yearly spend from expected task volume", () => {
  const quote = quotePremiumTask({ serviceCostMinor: 1000 });
  const forecast = forecastPremiumSpend({ quote, expectedTasksPerDay: 2 });
  assert.equal(forecast.day.estimatedSpendMinor, 10000);
  assert.equal(forecast.week.estimatedSpendMinor, 70000);
  assert.equal(forecast.month.estimatedSpendMinor, 300000);
  assert.equal(forecast.year.estimatedSpendMinor, 3650000);
  assert.equal(forecast.month.estimatedDeveloperShareMinor, 240000);
  assert.equal(forecast.month.estimatedServiceFundMinor, 60000);
  assert.equal(forecast.year.estimateOnly, true);
});

test("forecasts allow zero expected usage and reject invalid usage", () => {
  const quote = quotePremiumTask({ serviceCostMinor: 100 });
  assert.equal(forecastPremiumSpend({ quote, expectedTasksPerDay: 0 }).year.estimatedSpendMinor, 0);
  assert.throws(() => forecastPremiumSpend({ quote, expectedTasksPerDay: -1 }));
  assert.throws(() => forecastPremiumSpend({ quote, expectedTasksPerDay: "many" }));
  assert.throws(() => forecastPremiumSpend({ quote: null, expectedTasksPerDay: 1 }));
});
