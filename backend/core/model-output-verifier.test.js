"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { verifyModelExecutionResult, MAX_VERIFIED_TEXT_LENGTH } = require("./model-output-verifier");

test("accepts bounded non-empty assistant text with provider identity", () => {
  const result = verifyModelExecutionResult({
    provider: "local",
    result: { choices: [{ message: { role: "assistant", content: "A response." } }] }
  });
  assert.equal(result.verified, true);
  assert.equal(result.level, "structural_only");
  assert.equal(result.checks.providerIdentified, true);
});

test("rejects empty or malformed model output", () => {
  const result = verifyModelExecutionResult({ provider: "local", result: { choices: [] } });
  assert.equal(result.verified, false);
  assert.ok(result.failures.includes("responsePresent"));
});

test("rejects outputs exceeding the structural verification limit", () => {
  const result = verifyModelExecutionResult({
    provider: "local",
    result: { response: "x".repeat(MAX_VERIFIED_TEXT_LENGTH + 1) }
  });
  assert.equal(result.verified, false);
  assert.ok(result.failures.includes("responseIsBounded"));
});

test("does not claim factual correctness from structural checks", () => {
  const result = verifyModelExecutionResult({ provider: "local", result: { response: "Claim without sources." } });
  assert.match(result.reason, /factual correctness still requires independent evidence/);
});
