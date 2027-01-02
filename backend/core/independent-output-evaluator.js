"use strict";

const { extractAIResponse } = require("./ai-response-normalizer");
const { verifyEvidence } = require("./evidence-verifier");
const { validateClaimAssessments } = require("./claim-verification-engine");

/**
 * Independent output evaluation contract.
 * Structural checks, citation provenance, and claim-level evidence are kept
 * separate so that source presence is never mistaken for factual proof.
 */

function evaluateOutput({
  execution,
  answer = null,
  taskType = "general",
  researchRequired = false,
  researchPerformed = false,
  sources = [],
  claimAssessment = null
} = {}) {
  const raw = answer === null ? execution?.result : answer;
  const text = typeof raw === "string" ? raw : extractAIResponse(raw);
  const structural = {
    responsePresent: typeof text === "string" && text.trim().length > 0,
    responseBounded: typeof text === "string" && text.length <= 200000,
    providerIdentified: typeof execution?.provider === "string" && execution.provider.trim().length > 0
  };

  const evidence = verifyEvidence(text, {
    researchRequired: researchRequired === true,
    researchPerformed: researchPerformed === true,
    sources
  });

  const claimVerification = claimAssessment
    ? validateClaimAssessments(claimAssessment, sources)
    : null;

  const structuralPassed = Object.values(structural).every(Boolean);
  const evidencePassed = evidence.valid === true;
  const claimsNeedReview = Boolean(claimVerification && (
    claimVerification.counts.contradicted > 0 ||
    claimVerification.counts.insufficient_evidence > 0 ||
    claimVerification.claims.length === 0
  ));

  const passed = structuralPassed && evidencePassed && !claimsNeedReview;
  const status = !structuralPassed
    ? "structural_failure"
    : !evidencePassed
      ? "evidence_unavailable_or_invalid"
      : claimsNeedReview
        ? "claim_review_required"
        : researchRequired || claimVerification
          ? "evidence_checked_not_truth_guaranteed"
          : "structural_only";

  return {
    passed,
    verified: passed,
    status,
    taskType: String(taskType || "general").slice(0, 80),
    checks: { structural, evidence, claimVerification },
    limitations: [
      "URL provenance does not prove a factual claim.",
      "Claim assessments are bounded to the supplied excerpts and may require human review.",
      "No independent truth guarantee is made by this evaluator."
    ],
    reason: passed
      ? "The output passed the configured structural and evidence checks; this is not a universal guarantee of truth."
      : "The output did not pass every required evaluation gate and must not be reported as fully verified."
  };
}

module.exports = { evaluateOutput };
