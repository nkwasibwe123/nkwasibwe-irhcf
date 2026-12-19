"use strict";

/**
 * Evidence-led product value engine.
 * It measures customer outcomes and opportunity priority; it does not promise
 * a valuation, invent savings, or set a market price without real evidence.
 */
const finiteNonNegative = (value, name) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw Object.assign(new Error(name + " must be a finite non-negative number."), { code: "INVALID_" + name.toUpperCase() });
  }
  return number;
};

function calculateOutcomeValue(input = {}) {
  const currency = String(input.currency || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("A three-letter ISO currency code is required.");
  const periodDays = finiteNonNegative(input.periodDays, "periodDays");
  if (periodDays <= 0) throw new Error("periodDays must be greater than zero.");

  const hoursSaved = finiteNonNegative(input.hoursSaved ?? 0, "hoursSaved");
  const hourlyValue = finiteNonNegative(input.hourlyValue ?? 0, "hourlyValue");
  const additionalRevenue = finiteNonNegative(input.additionalRevenue ?? 0, "additionalRevenue");
  const avoidedLoss = finiteNonNegative(input.avoidedLoss ?? 0, "avoidedLoss");
  const implementationCost = finiteNonNegative(input.implementationCost ?? 0, "implementationCost");
  const operatingCost = finiteNonNegative(input.operatingCost ?? 0, "operatingCost");
  const otherBenefits = finiteNonNegative(input.otherBenefits ?? 0, "otherBenefits");
  const totalBenefit = hoursSaved * hourlyValue + additionalRevenue + avoidedLoss + otherBenefits;
  const totalCost = implementationCost + operatingCost;
  const netValue = totalBenefit - totalCost;
  const confidence = Math.min(1, Math.max(0, Number(input.evidenceConfidence ?? 0)));
  if (!Number.isFinite(confidence)) throw new Error("evidenceConfidence must be between 0 and 1.");

  return {
    currency,
    periodDays,
    totalBenefit: Number(totalBenefit.toFixed(2)),
    totalCost: Number(totalCost.toFixed(2)),
    netValue: Number(netValue.toFixed(2)),
    roiPercent: totalCost === 0 ? null : Number(((netValue / totalCost) * 100).toFixed(2)),
    evidenceConfidence: confidence,
    confidenceAdjustedNetValue: Number((netValue * confidence).toFixed(2)),
    benefitBreakdown: {
      timeSavings: Number((hoursSaved * hourlyValue).toFixed(2)),
      additionalRevenue,
      avoidedLoss,
      otherBenefits
    },
    limitations: [
      "Values are estimates supplied by the caller; attach source evidence before using them commercially.",
      "Do not count the same benefit in more than one category.",
      "ROI is meaningful only when benefit and cost cover the same period and scope."
    ]
  };
}

function scoreValueOpportunity(item = {}) {
  const bounded = (key, fallback, max) => {
    const n = Number(item[key] ?? fallback);
    if (!Number.isFinite(n)) throw new Error(key + " must be numeric.");
    return Math.min(max, Math.max(0, n));
  };
  const userImpact = bounded("userImpact", 3, 5);
  const frequency = bounded("frequency", 3, 5);
  const willingnessToPay = bounded("willingnessToPay", 1, 5);
  const evidenceConfidence = bounded("evidenceConfidence", 0.2, 1);
  const implementationEffort = Math.max(1, bounded("implementationEffort", 3, 5));
  const ongoingCost = Math.max(1, bounded("ongoingCost", 1, 5));
  const risk = Math.max(1, bounded("risk", 1, 5));
  const score = userImpact * frequency * willingnessToPay * evidenceConfidence /
    (implementationEffort * ongoingCost * risk);
  return Number(score.toFixed(4));
}

function assessCommercialReadiness(input = {}) {
  const blockers = [];
  const count = (key) => {
    const n = Number(input[key] ?? 0);
    if (!Number.isInteger(n) || n < 0) throw new Error(key + " must be a non-negative integer.");
    return n;
  };
  const verifiedCustomers = count("verifiedCustomers");
  const paidCustomers = count("paidCustomers");
  const independentlyVerifiedOutcomes = count("independentlyVerifiedOutcomes");
  const retentionCohorts = count("retentionCohorts");
  if (verifiedCustomers < 5) blockers.push("INSUFFICIENT_VALIDATED_CUSTOMERS");
  if (paidCustomers < 3) blockers.push("INSUFFICIENT_WILLINGNESS_TO_PAY_EVIDENCE");
  if (independentlyVerifiedOutcomes < 5) blockers.push("INSUFFICIENT_OUTCOME_EVIDENCE");
  if (retentionCohorts < 2) blockers.push("INSUFFICIENT_RETENTION_EVIDENCE");
  if (input.securityReviewPassed !== true) blockers.push("SECURITY_REVIEW_REQUIRED");
  if (input.privacyReviewPassed !== true) blockers.push("PRIVACY_REVIEW_REQUIRED");
  if (input.supportAndRecoveryTestPassed !== true) blockers.push("SUPPORT_AND_RECOVERY_TEST_REQUIRED");
  return {
    commerciallyValidated: blockers.length === 0,
    blockers,
    evidenceCounts: { verifiedCustomers, paidCustomers, independentlyVerifiedOutcomes, retentionCohorts },
    note: "Commercial readiness is not a company valuation or a guarantee of market demand."
  };
}

module.exports = { calculateOutcomeValue, scoreValueOpportunity, assessCommercialReadiness };
