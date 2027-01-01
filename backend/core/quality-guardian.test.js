"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { reviewTaskQuality } = require("./quality-guardian");
const { buildUserRequirementManifest } = require("./request-capability-planner");

test("passes a non-empty result approved by the configured verifier", () => {
  const review = reviewTaskQuality({
    result: { success: true, response: "The requested work is complete." },
    verification: { verified: true, evidence: ["functional check passed"] }
  });
  assert.equal(review.passed, true);
  assert.deepEqual(review.failures, []);
  assert.equal(review.policy.noProviderCalls, true);
});

test("rejects structured objects that contain no actual response or verified artifact", () => {
  for (const result of [
    {},
    { success: true },
    { success: true, metadata: { completed: true } },
    { success: true, error: null, diagnostics: "worker finished" }
  ]) {
    const review = reviewTaskQuality({ result, verification: { verified: true } });
    assert.equal(review.passed, false);
    assert.ok(review.failures.includes("RESULT_PRESENT"));
  }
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

test("validates supplied requirement coverage against the persisted original request", () => {
  const originalUserRequest = "Build the dashboard\nAdd authentication";
  const task = {
    task: originalUserRequest,
    metadata: {
      originalUserRequest,
      userRequirementManifest: buildUserRequirementManifest(originalUserRequest)
    }
  };
  const valid = reviewTaskQuality({
    task,
    result: { success: true, response: "Done.", requirementCoverage: [
      { id: "REQ-001", status: "IMPLEMENTED", evidence: "Dashboard route and UI test passed." },
      { id: "REQ-002", status: "IMPLEMENTED", evidence: "Authentication route and test passed." }
    ] },
    verification: { verified: true }
  });
  assert.equal(valid.passed, true);
  assert.ok(valid.checks.some(item => item.code === "REQUIREMENT_COVERAGE_VALID" && item.passed));

  const incomplete = reviewTaskQuality({
    task,
    result: { success: true, response: "Done.", requirementCoverage: [
      { id: "REQ-001", status: "IMPLEMENTED", evidence: "Dashboard route tested." }
    ] },
    verification: { verified: true }
  });
  assert.equal(incomplete.passed, false);
  assert.ok(incomplete.failures.includes("REQUIREMENT_COVERAGE_VALID"));
});

test("keeps legacy executor results compatible without claiming coverage was verified", () => {
  const review = reviewTaskQuality({
    task: {
      task: "Answer the question",
      metadata: {
        originalUserRequest: "Answer the question",
        userRequirementManifest: buildUserRequirementManifest("Answer the question")
      }
    },
    result: { success: true, response: "Here is the answer." },
    verification: { verified: true }
  });
  assert.equal(review.passed, true);
  assert.ok(!review.checks.some(item => item.code === "REQUIREMENT_COVERAGE_VALID"));
});

test("rejects a task when its persisted manifest no longer matches the original request", () => {
  const originalUserRequest = "Build the dashboard";
  const manifest = buildUserRequirementManifest(originalUserRequest);
  const review = reviewTaskQuality({
    task: {
      task: originalUserRequest,
      metadata: {
        originalUserRequest: originalUserRequest + " changed",
        userRequirementManifest: manifest
      }
    },
    result: { success: true, response: "Done." },
    verification: { verified: true }
  });
  assert.equal(review.passed, false);
  assert.ok(review.failures.includes("REQUIREMENT_MANIFEST_INTEGRITY"));
});
