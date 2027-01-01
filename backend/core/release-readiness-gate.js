"use strict";

const crypto = require("node:crypto");

const MAX_EVIDENCE_AGE_MS = 24 * 60 * 60 * 1000;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const REQUIRED_CI_CHECKS = [
  "IRHCF CI",
  "Backend Node Tests",
  "IRHCF Architecture Validation",
  "General Chat focused validation",
  "Sandbox runner safety checks"
];

function parseTime(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : NaN;
}

function stableSerialize(value) {
  if (Array.isArray(value)) return "[" + value.map(stableSerialize).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ":" + stableSerialize(value[key])
    ).join(",") + "}";
  }
  return JSON.stringify(value);
}

function verifyEvidenceAttestation(evidence, trustedPublicKey) {
  const attestation = evidence?.attestation;
  if (attestation?.algorithm !== "ed25519" ||
      typeof attestation.signature !== "string" ||
      !trustedPublicKey) return false;
  const signedEvidence = { ...evidence };
  delete signedEvidence.attestation;
  try {
    return crypto.verify(
      null,
      Buffer.from(stableSerialize(signedEvidence), "utf8"),
      trustedPublicKey,
      Buffer.from(attestation.signature, "base64")
    );
  } catch {
    return false;
  }
}

function assessReleaseReadiness(candidate, {
  now = Date.now(),
  maxEvidenceAgeMs = MAX_EVIDENCE_AGE_MS,
  trustedEvidencePublicKey = process.env.IRHCF_RELEASE_EVIDENCE_PUBLIC_KEY
} = {}) {
  const checks = [];
  const add = (code, passed, detail) => checks.push({ code, passed: passed === true, detail });
  const evidence = candidate?.releaseEvidence && typeof candidate.releaseEvidence === "object"
    ? candidate.releaseEvidence
    : {};
  const candidateSha = String(candidate?.commitSha || candidate?.sourceRevision || "").trim();

  const evidenceAttested = verifyEvidenceAttestation(evidence, trustedEvidencePublicKey);
  add("RELEASE_EVIDENCE_AUTHENTICATED", evidenceAttested,
    evidenceAttested
      ? "The complete release evidence is authenticated by the configured trusted Ed25519 attestor."
      : "Release evidence is unsigned, invalid, or has no configured trusted public key; self-reported readiness fields are not trusted.");


  add("CANDIDATE_REVISION_PRESENT", /^[a-f0-9]{40}$/i.test(candidateSha),
    "A full 40-character candidate source revision is required.");

  const ci = Array.isArray(evidence.ciChecks) ? evidence.ciChecks : [];
  const ciNames = ci.map(item => String(item?.name || ""));
  const ciByName = new Map(ci.map(item => [String(item?.name || ""), item]));
  const ciValid = new Set(ciNames).size === ciNames.length && REQUIRED_CI_CHECKS.every(name => {
    const item = ciByName.get(name);
    const completedAt = parseTime(item?.completedAt);
    return item?.status === "success" &&
      String(item?.commitSha || "").toLowerCase() === candidateSha.toLowerCase() &&
      Number.isFinite(completedAt) &&
      now - completedAt >= 0 &&
      now - completedAt <= maxEvidenceAgeMs;
  });
  add("CI_EVIDENCE_FRESH_AND_REVISION_BOUND", ciValid,
    "Every required CI workflow must succeed freshly against the exact candidate revision.");

  const suites = evidence.testSuites || {};
  const requiredSuites = ["unit", "integration", "security", "build"];
  const suitesValid = requiredSuites.every(name => suites[name]?.status === "passed" &&
    String(suites[name]?.commitSha || "").toLowerCase() === candidateSha.toLowerCase());
  add("REQUIRED_TEST_SUITES_PASSED", suitesValid,
    "Unit, integration, security and build suites must all pass against the exact candidate revision.");

  const audit = evidence.securityAudit || {};
  const auditAt = parseTime(audit.completedAt);
  const securityValid = audit.status === "passed" &&
    Number.isInteger(audit.criticalFindings) && audit.criticalFindings === 0 &&
    Number.isInteger(audit.highFindings) && audit.highFindings === 0 &&
    Number.isFinite(auditAt) && now - auditAt >= 0 && now - auditAt <= maxEvidenceAgeMs &&
    String(audit.commitSha || "").toLowerCase() === candidateSha.toLowerCase();
  add("SECURITY_AUDIT_CLEAN_AND_FRESH", securityValid,
    "A fresh revision-bound security audit with zero critical and high findings is required.");

  const cost = evidence.costPolicy || {};
  const costValid = cost.zeroCostConfirmed === true &&
    Number(cost.billableOperations || 0) === 0 &&
    Number(cost.unapprovedCharges || 0) === 0;
  add("ZERO_COST_POLICY_PRESERVED", costValid,
    "Release evidence must confirm zero billable operations and zero unapproved charges.");

  const artifacts = Array.isArray(evidence.artifacts) ? evidence.artifacts : [];
  const seen = new Set();
  const artifactsValid = artifacts.length > 0 && artifacts.every(item => {
    const name = String(item?.name || "");
    const digest = String(item?.sha256 || "");
    const bytes = typeof item?.content === "string" ? Buffer.byteLength(item.content, "utf8") : -1;
    const actualDigest = typeof item?.content === "string"
      ? crypto.createHash("sha256").update(item.content, "utf8").digest("hex")
      : "";
    if (!SAFE_NAME.test(name) || name.includes("..") || seen.has(name)) return false;
    seen.add(name);
    return item?.verified === true && Number.isInteger(item.bytes) && item.bytes > 0 &&
      bytes === item.bytes && /^[a-f0-9]{64}$/i.test(digest) &&
      actualDigest.toLowerCase() === digest.toLowerCase();
  });
  add("ARTIFACTS_VERIFIED_AND_HASHED", artifactsValid,
    "Every artifact must have a safe unique name, positive size, verified status and SHA-256 digest.");

  const staging = evidence.stagingHealth || {};
  const stagingValid = staging.status === "healthy" &&
    staging.verified === true &&
    String(staging.commitSha || "").toLowerCase() === candidateSha.toLowerCase() &&
    Number.isFinite(parseTime(staging.checkedAt)) &&
    now - parseTime(staging.checkedAt) >= 0 &&
    now - parseTime(staging.checkedAt) <= maxEvidenceAgeMs;
  add("STAGING_HEALTH_MATCHES_CANDIDATE", stagingValid,
    "A fresh staging health check for the exact candidate revision is required.");

  const rollback = evidence.rollback || {};
  const rollbackValid = rollback.verified === true &&
    typeof rollback.strategy === "string" && rollback.strategy.trim().length >= 8;
  add("ROLLBACK_PLAN_VERIFIED", rollbackValid,
    "A tested rollback strategy must be recorded before release readiness can pass.");

  const failures = checks.filter(item => !item.passed);
  return {
    approved: failures.length === 0,
    status: failures.length === 0 ? "RELEASE_READINESS_APPROVED" : "RELEASE_BLOCKED",
    reviewer: "IRHCF Independent Release Readiness Gate",
    version: "1.0.0",
    candidateSha: candidateSha || null,
    checkedAt: new Date(now).toISOString(),
    checks,
    failures: failures.map(item => item.code),
    policy: {
      noHumanApprovalRequiredForObjectiveReadiness: true,
      noAutomaticPromotion: true,
      noAutomaticDeployment: true,
      zeroCostRequired: true
    }
  };
}

module.exports = { assessReleaseReadiness, MAX_EVIDENCE_AGE_MS, REQUIRED_CI_CHECKS, stableSerialize, verifyEvidenceAttestation };
