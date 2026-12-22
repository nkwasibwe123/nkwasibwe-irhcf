"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildCreatorVenturePlan,
  calculateRevenueSplit,
  canPublish,
  PIPELINE
} = require("./creator-business-autopilot");

test("creator venture plan contains a gated multi-agent production pipeline", () => {
  const plan = buildCreatorVenturePlan({
    userId: 7,
    ventureName: "Science Stories",
    niche: "Everyday science explained",
    audience: "Curious young adults"
  });
  assert.equal(plan.status, "awaiting_user_channel_setup");
  assert.equal(plan.pipeline.length, PIPELINE.length);
  assert.equal(plan.pipeline.some(step => step.id === "creator_approval"), true);
  assert.equal(plan.policies.explicitApprovalBeforeFirstPublicUpload, true);
});

test("existing channel plan waits for OAuth connection", () => {
  const plan = buildCreatorVenturePlan({
    userId: 7,
    ventureName: "Science Stories",
    niche: "Science",
    audience: "Learners",
    channelIntent: "existing_channel"
  });
  assert.equal(plan.status, "awaiting_oauth_connection");
});

test("revenue split deducts costs before 90/10 allocation", () => {
  const result = calculateRevenueSplit({
    grossMinor: 100000,
    refundsMinor: 5000,
    platformFeesMinor: 5000,
    productionCostsMinor: 10000,
    taxesMinor: 0,
    currency: "RWF",
    settlement: { status: "settled", provider: "flutterwave", providerReference: "txn_123", verifiedAt: "2026-12-22T12:00:00.000Z" }
  });
  assert.equal(result.distributableMinor, 80000);
  assert.equal(result.split.developerShareMinor, 72000);
  assert.equal(result.split.userShareMinor, 8000);
  assert.equal(result.split.developerShareMinor + result.split.userShareMinor, 80000);
  assert.equal(result.payoutReady, false);
});

test("revenue cannot be distributed before settlement verification", () => {
  assert.throws(() => calculateRevenueSplit({
    grossMinor: 1000,
    currency: "RWF",
    settlement: { status: "pending", provider: "flutterwave", providerReference: "txn_456", verifiedAt: "2026-12-22T12:00:00.000Z" }
  }), /settlement record/);
});

test("publishing is blocked until OAuth, rights, quality and user approval pass", () => {
  const blocked = canPublish({ oauthAuthorized: true, rightsReviewPassed: true, qualityReviewPassed: true, privacyStatus: "public" });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.blockers.includes("explicit_user_approval_required"));
  const allowed = canPublish({ oauthAuthorized: true, rightsReviewPassed: true, qualityReviewPassed: true, userApproved: true, privacyStatus: "unlisted" });
  assert.equal(allowed.allowed, true);
});

test("revenue allocation preserves exact integer totals for large safe amounts", () => {
  const grossMinor = Number.MAX_SAFE_INTEGER;
  const result = calculateRevenueSplit({
    grossMinor,
    currency: "RWF",
    settlement: { status: "settled", provider: "provider", providerReference: "large_txn", verifiedAt: "2026-12-22T12:00:00.000Z" }
  });
  assert.equal(result.split.developerShareMinor + result.split.userShareMinor, grossMinor);
});
