"use strict";

const { buildImprovementProposal } = require("./self-improvement");

const MIN_CONFIDENCE = 0.8;
const MAX_REVIEWS_PER_RESULT = 16;

function normalizeRecommendation(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const decision = String(value.decision || "").trim().toLowerCase();
  const confidence = Number(value.confidence);
  const target = String(value.target || "").trim().slice(0, 200);
  const reason = String(value.reason || "").trim().slice(0, 2000);
  const changes = Array.isArray(value.changes)
    ? value.changes.slice(0, 12).map(item => String(item || "").trim().slice(0, 1000)).filter(Boolean)
    : [];
  const risks = Array.isArray(value.risks)
    ? value.risks.slice(0, 12).map(item => String(item || "").trim().slice(0, 1000)).filter(Boolean)
    : [];
  const tests = Array.isArray(value.tests)
    ? value.tests.slice(0, 12).map(item => String(item || "").trim().slice(0, 1000)).filter(Boolean)
    : [];
  if (!["implement", "monitor", "reject"].includes(decision) ||
      !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  return { decision, confidence, target, reason, changes, risks, tests };
}

function createResearchReviewProposalBridge({ pool, ownerEmail = "", minConfidence = MIN_CONFIDENCE } = {}) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("Research proposal bridge requires a PostgreSQL query interface");
  }
  const email = String(ownerEmail || "").trim().toLowerCase();
  if (!email || email.length > 320 || !email.includes("@")) {
    throw new TypeError("A configured owner email is required for research proposal attribution");
  }
  const threshold = Number(minConfidence);
  if (!Number.isFinite(threshold) || threshold < 0.8 || threshold > 1) {
    throw new RangeError("Research proposal confidence threshold must be between 0.8 and 1");
  }

  async function persist(result) {
    if (!result || !Array.isArray(result.reviews) || result.reviews.length > MAX_REVIEWS_PER_RESULT) {
      throw new TypeError("Invalid completed research review result");
    }
    const owner = await pool.query(
      "SELECT id FROM users WHERE lower(email)=lower($1) LIMIT 1",
      [email]
    );
    const userId = Number(owner.rows?.[0]?.id);
    if (!Number.isSafeInteger(userId) || userId < 1) {
      throw new Error("Configured platform owner account could not be resolved in the users table");
    }

    const saved = [];
    const ignored = [];
    const securityReview = result.reviews.find(item => item?.reviewRole === "independent-security-review");
    const securityRecommendation = normalizeRecommendation(securityReview?.result?.recommendation);
    const specialistRejected = result.reviews.some(item =>
      normalizeRecommendation(item?.result?.recommendation)?.decision === "reject");
    if (!securityReview || !securityRecommendation || securityRecommendation.decision !== "implement" ||
        securityRecommendation.confidence < threshold || specialistRejected) {
      return Object.freeze({
        taskId: String(result.taskId || "").slice(0, 100),
        proposalsSaved: 0,
        reviewsIgnored: result.reviews.length,
        blockedBySecurity: !securityReview || !securityRecommendation ||
          securityRecommendation.decision !== "implement" || securityRecommendation.confidence < threshold,
        blockedBySpecialist: specialistRejected,
        proposals: Object.freeze([])
      });
    }
    for (const review of result.reviews) {
      if (review?.reviewRole === "independent-security-review") {
        ignored.push(String(review?.jobId || "").slice(0, 160));
        continue;
      }
      const recommendation = normalizeRecommendation(review?.result?.recommendation);
      if (!recommendation || recommendation.decision !== "implement" ||
          recommendation.confidence < threshold || !recommendation.target ||
          !recommendation.reason || recommendation.changes.length === 0) {
        ignored.push(String(review?.jobId || "").slice(0, 160));
        continue;
      }
      const proposal = buildImprovementProposal({
        target: recommendation.target,
        reason: recommendation.reason,
        changes: recommendation.changes,
        fingerprintKey: String(result.taskId || "") + ":" + String(review.reviewRole || ""),
        evidence: [{
          kind: "continuous_research_review",
          taskId: String(result.taskId || "").slice(0, 100),
          jobId: String(review.jobId || "").slice(0, 180),
          reviewRole: String(review.reviewRole || "").slice(0, 100),
          source: review.result?.source || null,
          report: String(review.result?.report || "").slice(0, 12000),
          confidence: recommendation.confidence,
          risks: recommendation.risks,
          tests: recommendation.tests,
          productionChangeAllowed: false
        }]
      });
      const inserted = await pool.query(
        `INSERT INTO self_improvement_proposals
           (id,user_id,fingerprint,target,reason,changes,evidence,status)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,'PROPOSED')
         ON CONFLICT (user_id,fingerprint) DO UPDATE
           SET evidence=EXCLUDED.evidence, updated_at=CURRENT_TIMESTAMP
           WHERE self_improvement_proposals.status IN ('PROPOSED','BLOCKED')
         RETURNING id,target,status`,
        [proposal.id, userId, proposal.fingerprint, proposal.target, proposal.reason,
          JSON.stringify(proposal.changes), JSON.stringify(proposal.evidence)]
      );
      if (inserted.rows?.[0]) saved.push(inserted.rows[0]);
      else ignored.push(String(review.jobId || "").slice(0, 160));
    }
    return Object.freeze({
      taskId: String(result.taskId || "").slice(0, 100),
      proposalsSaved: saved.length,
      reviewsIgnored: ignored.length,
      proposals: Object.freeze(saved)
    });
  }

  return Object.freeze({ persist });
}

module.exports = {
  MIN_CONFIDENCE,
  normalizeRecommendation,
  createResearchReviewProposalBridge
};
