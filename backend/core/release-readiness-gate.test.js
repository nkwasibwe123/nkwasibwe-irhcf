"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { assessReleaseReadiness, REQUIRED_CI_CHECKS, stableSerialize } = require("./release-readiness-gate");

const signingKeys = crypto.generateKeyPairSync("ed25519");
const TRUSTED_PUBLIC_KEY = signingKeys.publicKey.export({ type: "spki", format: "pem" });

const SHA = "a".repeat(40);
const NOW = Date.parse("2027-01-01T10:00:00.000Z");

function assess(candidate, options = {}) {
  return assessReleaseReadiness(candidate, { trustedEvidencePublicKey: TRUSTED_PUBLIC_KEY, ...options });
}

function validCandidate() {
  const fresh = new Date(NOW - 60_000).toISOString();
  const releaseEvidence = {
      ciChecks: REQUIRED_CI_CHECKS.map(name => ({ name, status: "success", commitSha: SHA, completedAt: fresh })),
      testSuites: Object.fromEntries(["unit", "integration", "security", "build"].map(name =>
        [name, { status: "passed", commitSha: SHA }]
      )),
      securityAudit: { status: "passed", commitSha: SHA, criticalFindings: 0, highFindings: 0, completedAt: fresh },
      costPolicy: { zeroCostConfirmed: true, billableOperations: 0, unapprovedCharges: 0 },
      artifacts: [{ name: "app.tar.gz", verified: true, content: "verified candidate bytes", bytes: Buffer.byteLength("verified candidate bytes"), sha256: crypto.createHash("sha256").update("verified candidate bytes").digest("hex") }],
      stagingHealth: { status: "healthy", verified: true, commitSha: SHA, checkedAt: fresh },
      rollback: { verified: true, strategy: "Restore previous immutable release and verify health." }
  };
  releaseEvidence.attestation = {
    algorithm: "ed25519",
    signature: crypto.sign(null, Buffer.from(stableSerialize(releaseEvidence), "utf8"), signingKeys.privateKey).toString("base64")
  };
  return { commitSha: SHA, releaseEvidence };
}

test("approves objective release readiness only when all revision-bound evidence passes", () => {
  const result = assess(validCandidate(), { now: NOW });
  assert.equal(result.approved, true);
  assert.equal(result.status, "RELEASE_READINESS_APPROVED");
  assert.deepEqual(result.failures, []);
  assert.equal(result.policy.noAutomaticDeployment, true);
});

test("fails closed when evidence is missing", () => {
  const result = assess({ commitSha: SHA }, { now: NOW });
  assert.equal(result.approved, false);
  assert.equal(result.status, "RELEASE_BLOCKED");
  assert.ok(result.failures.includes("CI_EVIDENCE_FRESH_AND_REVISION_BOUND"));
  assert.ok(result.failures.includes("ZERO_COST_POLICY_PRESERVED"));
});

test("rejects release readiness when even one required CI workflow is absent", () => {
  const candidate = validCandidate();
  candidate.releaseEvidence.ciChecks = candidate.releaseEvidence.ciChecks.slice(1);
  const result = assess(candidate, { now: NOW });
  assert.equal(result.approved, false);
  assert.ok(result.failures.includes("CI_EVIDENCE_FRESH_AND_REVISION_BOUND"));
});

test("rejects CI or test evidence for a different candidate revision", () => {
  const candidate = validCandidate();
  candidate.releaseEvidence.ciChecks[0].commitSha = "c".repeat(40);
  candidate.releaseEvidence.testSuites.unit.commitSha = "c".repeat(40);
  const result = assess(candidate, { now: NOW });
  assert.equal(result.approved, false);
  assert.ok(result.failures.includes("CI_EVIDENCE_FRESH_AND_REVISION_BOUND"));
  assert.ok(result.failures.includes("REQUIRED_TEST_SUITES_PASSED"));
});

test("rejects stale, future-dated, or failed CI and security evidence", () => {
  for (const mutate of [
    c => { c.releaseEvidence.ciChecks[0].completedAt = new Date(NOW - 25 * 60 * 60 * 1000).toISOString(); },
    c => { c.releaseEvidence.ciChecks[0].completedAt = new Date(NOW + 60_000).toISOString(); },
    c => { c.releaseEvidence.securityAudit.highFindings = 1; },
    c => { c.releaseEvidence.securityAudit.status = "failed"; }
  ]) {
    const candidate = validCandidate();
    mutate(candidate);
    assert.equal(assess(candidate, { now: NOW }).approved, false);
  }
});

test("rejects billable operations, unverified artifacts and unsafe duplicate names", () => {
  const candidate = validCandidate();
  candidate.releaseEvidence.costPolicy.billableOperations = 1;
  candidate.releaseEvidence.artifacts.push({
    name: "../escape", verified: true, content: "bad", bytes: 3, sha256: crypto.createHash("sha256").update("bad").digest("hex")
  });
  const result = assess(candidate, { now: NOW });
  assert.equal(result.approved, false);
  assert.ok(result.failures.includes("ZERO_COST_POLICY_PRESERVED"));
  assert.ok(result.failures.includes("ARTIFACTS_VERIFIED_AND_HASHED"));
});

test("rejects tampered artifact bytes and duplicate CI workflow evidence", () => {
  const tampered = validCandidate();
  tampered.releaseEvidence.artifacts[0].content = "modified after hashing";
  assert.ok(assess(tampered, { now: NOW }).failures.includes("ARTIFACTS_VERIFIED_AND_HASHED"));

  const duplicate = validCandidate();
  duplicate.releaseEvidence.ciChecks.push({ ...duplicate.releaseEvidence.ciChecks[0] });
  assert.ok(assess(duplicate, { now: NOW }).failures.includes("CI_EVIDENCE_FRESH_AND_REVISION_BOUND"));
});

test("requires candidate-matched staging health and a verified rollback strategy", () => {
  const candidate = validCandidate();
  candidate.releaseEvidence.stagingHealth.commitSha = "c".repeat(40);
  candidate.releaseEvidence.rollback.verified = false;
  const result = assess(candidate, { now: NOW });
  assert.equal(result.approved, false);
  assert.ok(result.failures.includes("STAGING_HEALTH_MATCHES_CANDIDATE"));
  assert.ok(result.failures.includes("ROLLBACK_PLAN_VERIFIED"));
});

test("fails closed when release evidence is unsigned or the trusted key is missing", () => {
  const candidate = validCandidate();
  assert.ok(assessReleaseReadiness(candidate, { now: NOW }).failures.includes("RELEASE_EVIDENCE_AUTHENTICATED"));
  const unsigned = validCandidate();
  delete unsigned.releaseEvidence.attestation;
  assert.ok(assessReleaseReadiness(unsigned, { now: NOW, trustedEvidencePublicKey: TRUSTED_PUBLIC_KEY }).failures.includes("RELEASE_EVIDENCE_AUTHENTICATED"));
});

test("rejects release evidence tampering after Ed25519 signing", () => {
  const candidate = validCandidate();
  candidate.releaseEvidence.costPolicy.billableOperations = 1;
  const result = assess(candidate, { now: NOW });
  assert.ok(result.failures.includes("RELEASE_EVIDENCE_AUTHENTICATED"));
  assert.equal(result.approved, false);
});
