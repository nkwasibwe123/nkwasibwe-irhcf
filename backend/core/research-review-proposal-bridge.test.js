"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeRecommendation,
  createResearchReviewProposalBridge
} = require("./research-review-proposal-bridge");

function recommendation(overrides = {}) {
  return {
    decision: "implement",
    confidence: 0.92,
    target: "agent-orchestration",
    reason: "Evidence supports a bounded improvement.",
    changes: ["Build an isolated capability candidate."],
    risks: ["Compatibility must be checked."],
    tests: ["Run regression tests."],
    ...overrides
  };
}

test("normalizes and bounds structured research recommendations", () => {
  const result = normalizeRecommendation(recommendation());
  assert.equal(result.decision, "implement");
  assert.equal(result.confidence, 0.92);
  assert.equal(normalizeRecommendation({ decision: "execute", confidence: 1 }), null);
  assert.equal(normalizeRecommendation({ decision: "implement", confidence: 1.2 }), null);
});

test("persists only high-confidence implementation proposals for the owner", async () => {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("SELECT id FROM users")) return { rows: [{ id: 7 }] };
      return { rows: [{ id: params[0], target: params[3], status: "PROPOSED" }] };
    }
  };
  const bridge = createResearchReviewProposalBridge({ pool, ownerEmail: "owner@example.test" });
  const result = await bridge.persist({
    taskId: "a".repeat(64),
    reviews: [
      { jobId: "job-security", reviewRole: "independent-security-review", result: {
        recommendation: recommendation({ target: "security-review", changes: ["Validate the candidate in isolation."] }),
        report: "Independent security approval"
      }},
      { jobId: "job-a", reviewRole: "software-factory-research", result: {
        recommendation: recommendation(), report: "review evidence"
      }},
      { jobId: "job-b", reviewRole: "general-research-triage", result: {
        recommendation: recommendation({ confidence: 0.79 })
      }},
      { jobId: "job-c", reviewRole: "security", result: {
        recommendation: recommendation({ decision: "monitor" })
      }}
    ]
  });
  assert.equal(result.proposalsSaved, 1);
  assert.equal(result.reviewsIgnored, 3);
  const insert = calls.find(call => call.sql.includes("INSERT INTO self_improvement_proposals"));
  assert.ok(insert);
  assert.equal(insert.params[1], 7);
  assert.equal(insert.params[3], "agent-orchestration");
  assert.match(insert.sql, /ON CONFLICT \(user_id,fingerprint\)/);
});

test("fails closed if the owner account cannot be resolved", async () => {
  const bridge = createResearchReviewProposalBridge({
    ownerEmail: "owner@example.test",
    pool: { async query() { return { rows: [] }; } }
  });
  await assert.rejects(() => bridge.persist({ taskId: "x", reviews: [] }), /owner account could not be resolved/);
});

test("requires a valid owner email and confidence threshold", () => {
  assert.throws(() => createResearchReviewProposalBridge({ pool: { query() {} } }), /owner email/);
  assert.throws(() => createResearchReviewProposalBridge({
    pool: { query() {} }, ownerEmail: "owner@example.test", minConfidence: 0.5
  }), /between 0.8 and 1/);
});

test("blocks every candidate proposal when independent security rejects the research", async () => {
  let inserts = 0;
  const pool = {
    async query(sql) {
      if (sql.includes("SELECT id FROM users")) return { rows: [{ id: 7 }] };
      if (sql.includes("INSERT INTO self_improvement_proposals")) inserts += 1;
      return { rows: [] };
    }
  };
  const bridge = createResearchReviewProposalBridge({ pool, ownerEmail: "owner@example.test" });
  const result = await bridge.persist({
    taskId: "b".repeat(64),
    reviews: [
      { jobId: "job-a", reviewRole: "software-factory-research", result: {
        recommendation: recommendation(), report: "Build this."
      }},
      { jobId: "job-security", reviewRole: "independent-security-review", result: {
        recommendation: recommendation({ decision: "reject", confidence: 0.99 }), report: "Security veto."
      }}
    ]
  });
  assert.equal(result.proposalsSaved, 0);
  assert.equal(result.blockedBySecurity, true);
  assert.equal(inserts, 0);
});
