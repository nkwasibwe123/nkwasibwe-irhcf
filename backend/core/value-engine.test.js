"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateOutcomeValue, scoreValueOpportunity, assessCommercialReadiness } = require("./value-engine");

test("calculates customer outcome value transparently", () => {
  const result = calculateOutcomeValue({
    currency: "RWF", periodDays: 30, hoursSaved: 10, hourlyValue: 2000,
    additionalRevenue: 50000, avoidedLoss: 5000, implementationCost: 10000,
    operatingCost: 5000, evidenceConfidence: 0.8
  });
  assert.equal(result.totalBenefit, 75000);
  assert.equal(result.totalCost, 15000);
  assert.equal(result.netValue, 60000);
  assert.equal(result.roiPercent, 400);
  assert.equal(result.confidenceAdjustedNetValue, 48000);
});

test("rejects missing currency, invalid periods and fabricated numeric inputs", () => {
  assert.throws(() => calculateOutcomeValue({ periodDays: 1 }), /currency/);
  assert.throws(() => calculateOutcomeValue({ currency: "RWF", periodDays: 0 }), /periodDays/);
  assert.throws(() => calculateOutcomeValue({ currency: "RWF", periodDays: 1, hoursSaved: -1 }), /hoursSaved/);
});

test("ranks evidenced, high-impact opportunities above weak ones", () => {
  const strong = scoreValueOpportunity({ userImpact: 5, frequency: 5, willingnessToPay: 5, evidenceConfidence: 1, implementationEffort: 1, ongoingCost: 1, risk: 1 });
  const weak = scoreValueOpportunity({ userImpact: 1, frequency: 1, willingnessToPay: 1, evidenceConfidence: 0.1, implementationEffort: 5, ongoingCost: 5, risk: 5 });
  assert.ok(strong > weak);
});

test("commercial readiness fails closed until customer and safety evidence exists", () => {
  const incomplete = assessCommercialReadiness({});
  assert.equal(incomplete.commerciallyValidated, false);
  assert.ok(incomplete.blockers.includes("SECURITY_REVIEW_REQUIRED"));
  const complete = assessCommercialReadiness({
    verifiedCustomers: 5, paidCustomers: 3, independentlyVerifiedOutcomes: 5,
    retentionCohorts: 2, securityReviewPassed: true, privacyReviewPassed: true,
    supportAndRecoveryTestPassed: true
  });
  assert.equal(complete.commerciallyValidated, true);
});
