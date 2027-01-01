"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { reviewTaskQuality } = require("./quality-guardian");

test("passes a non-empty result approved by the configured verifier", () => {
  const review = reviewTaskQuality({
    result: { success: true, response: "The requested work is complete." },
    verification: { verified: true, evidence: ["functional check passed"] }
  });
  assert.equal(review.passed, true);
  assert.deepEqual(review.failures, []);
  assert.equal(review.policy.noProviderCalls, true);
});

test("fails closed on missing, empty, or explicitly failed execution results", () => {
  for (const result of [null, "  ", { success: false }, { error: { code: "UPSTREAM_FAILED" } }]) {
    const review = reviewTaskQuality({ result, verification: { verified: true } });
    assert.equal(review.passed, false);
    assert.ok(review.failures.includes("RESULT_PRESENT") || review.failures.includes("EXECUTION_SUCCEEDED"));
  }
});

test("requires the configured verifier to approve the output", () => {
  const review = reviewTaskQuality({
    result: { success: true, response: "Looks good." },
    verification: { verified: false }
  });
  assert.equal(review.passed, false);
  assert.ok(review.failures.includes("INDEPENDENT_VERIFIER_PASSED"));
});

test("rejects incomplete required artifact bundles", () => {
  const review = reviewTaskQuality({
    result: {
      success: true,
      taskAction: {
        required: true,
        verified: true,
        expectedFiles: ["index.html", "style.css"],
        artifacts: [{ name: "index.html", content: "<html></html>", verified: true }]
      }
    },
    verification: { verified: true }
  });
  assert.equal(review.passed, false);
  assert.ok(review.failures.includes("REQUIRED_ARTIFACT_BUNDLE_VERIFIED"));
});

test("accepts exact verified artifact bundles with unique safe names", () => {
  const review = reviewTaskQuality({
    result: {
      success: true,
      taskAction: {
        required: true,
        verified: true,
        expectedFiles: ["index.html", "style.css"],
        artifacts: [
          { name: "index.html", content: "<html></html>", verified: true },
          { name: "style.css", content: "body { margin: 0; }", verified: true }
        ]
      }
    },
    verification: { verified: true }
  });
  assert.equal(review.passed, true);
  assert.ok(review.checks.some(item => item.code === "REQUIRED_ARTIFACT_BUNDLE_VERIFIED" && item.passed));
});

test("rejects unsafe, duplicate, and unverified artifact entries", () => {
  const review = reviewTaskQuality({
    result: {
      success: true,
      taskAction: {
        required: true,
        verified: true,
        expectedFiles: ["index.html"],
        artifacts: [
          { name: "../index.html", content: "bad", verified: true },
          { name: "index.html", content: "ok", verified: true },
          { name: "index.html", content: "duplicate", verified: true }
        ]
      }
    },
    verification: { verified: true }
  });
  assert.equal(review.passed, false);
  assert.ok(review.failures.includes("REQUIRED_ARTIFACT_BUNDLE_VERIFIED"));
});

test("rejects contradictory production-readiness claims", () => {
  const review = reviewTaskQuality({
    result: {
      success: true,
      productionReady: true,
      taskAction: { productionReady: false, verificationLevel: "static-content" }
    },
    verification: { verified: true }
  });
  assert.equal(review.passed, false);
  assert.ok(review.failures.includes("PRODUCTION_READINESS_CLAIM_CONSISTENT"));
});
