"use strict";

const { extractAIResponse } = require("./ai-response-normalizer");

const MAX_VERIFIED_TEXT_LENGTH = 200000;

/**
 * Deterministic structural verification of model output.
 * This does not prove factual correctness; source and task-specific
 * semantic checks remain separate gates.
 */
function verifyModelExecutionResult(execution) {
  const result = execution?.result;
  const text = extractAIResponse(result);
  const checks = {
    responsePresent: Boolean(text),
    responseIsBounded: typeof text === "string" && text.length <= MAX_VERIFIED_TEXT_LENGTH,
    providerIdentified: typeof execution?.provider === "string" && execution.provider.trim().length > 0
  };
  const failures = Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name);
  return {
    verified: failures.length === 0,
    level: "structural_only",
    checks,
    failures,
    reason: failures.length
      ? "Model output failed deterministic structural checks; this is not a factual or semantic verification."
      : "Non-empty bounded assistant text and provider identity were verified; factual correctness still requires independent evidence."
  };
}

module.exports = { MAX_VERIFIED_TEXT_LENGTH, verifyModelExecutionResult };
