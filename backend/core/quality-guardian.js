"use strict";

/**
 * Deterministic, zero-provider-cost quality gate for task delivery.
 * This is an independent structural review after the configured verifier;
 * it does not replace functional, security, or human review.
 */

const {
  verifyRequirementCoverage,
  verifyRequirementManifestIntegrity
} = require("./requirement-completion-verifier");

const SAFE_ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

function reviewTaskQuality({ task, result, verification } = {}) {
  const checks = [];
  const add = (code, passed, detail) => checks.push({ code, passed: passed === true, detail });

  const textCandidates = typeof result === "string"
    ? [result]
    : [
        result?.response,
        result?.response?.content,
        result?.answer,
        result?.output,
        result?.content,
        result?.result,
        result?.result?.output_text
      ];
  const hasTextOutput = textCandidates.some(value =>
    typeof value === "string" && value.trim().length > 0
  );
  const artifactItems = Array.isArray(result?.taskAction?.artifacts)
    ? result.taskAction.artifacts
    : [];
  const hasVerifiedArtifactOutput = result?.taskAction?.required === true &&
    result.taskAction.verified === true &&
    artifactItems.some(item =>
      SAFE_ARTIFACT_NAME.test(String(item?.name || "")) &&
      !String(item?.name || "").includes("..") &&
      item?.verified === true &&
      typeof item.content === "string" &&
      item.content.trim().length > 0
    );
  const hasResult = hasTextOutput || hasVerifiedArtifactOutput;
  add("RESULT_PRESENT", hasResult,
    hasResult
      ? "A non-empty textual response or verified artifact output was produced."
      : "No usable response content or verified artifact output was produced.");

  const providerSucceeded = result?.success !== false &&
    result?.result?.success !== false && !result?.error;
  add("EXECUTION_SUCCEEDED", providerSucceeded,
    providerSucceeded ? "No explicit execution failure is present." : "The result contains an explicit execution failure.");

  const responseQuality = result?.agent?.responseQuality?.verified !== false;
  add("RESPONSE_QUALITY_NOT_REJECTED", responseQuality,
    responseQuality ? "No upstream quality rejection is present." : "The upstream response quality check rejected the output.");

  const verifierPassed = verification?.verified === true;
  add("INDEPENDENT_VERIFIER_PASSED", verifierPassed,
    verifierPassed ? "The configured task verifier approved the result." : "The configured task verifier did not approve the result.");

  if (result && typeof result === "object" && result.taskAction?.required === true) {
    const action = result.taskAction;
    const artifacts = Array.isArray(action.artifacts) ? action.artifacts : [];
    const expected = Array.isArray(action.expectedFiles) ? action.expectedFiles : [];
    const seen = new Set();
    const duplicates = [];
    const validArtifacts = artifacts.filter(item => {
      const name = String(item?.name || "");
      if (seen.has(name)) duplicates.push(name);
      seen.add(name);
      return SAFE_ARTIFACT_NAME.test(name) && !name.includes("..") &&
        item?.verified === true && typeof item.content === "string" &&
        item.content.trim().length > 0;
    });
    const expectedPresent = expected.length
      ? expected.every(name => validArtifacts.some(item => item.name === name))
      : validArtifacts.length > 0;
    const artifactBundlePassed = action.verified === true &&
      validArtifacts.length === artifacts.length && expectedPresent && duplicates.length === 0;
    add("REQUIRED_ARTIFACT_BUNDLE_VERIFIED", artifactBundlePassed,
      artifactBundlePassed
        ? "Every required artifact has verified, non-empty content and a safe unique filename."
        : "The required artifact bundle is incomplete, duplicated, unsafe, or not verified.");
  }

  const claimsProductionReady = result?.productionReady === true;
  const explicitlyNotProductionReady = result?.taskAction?.productionReady === false ||
    result?.taskAction?.verificationLevel === "static-content";
  const productionClaimConsistent = !(claimsProductionReady && explicitlyNotProductionReady);
  add("PRODUCTION_READINESS_CLAIM_CONSISTENT", productionClaimConsistent,
    productionClaimConsistent
      ? "Production-readiness claims do not contradict the artifact verification level."
      : "The result claims production readiness while its artifact metadata explicitly denies it.");

  // When an executor supplies structured coverage, validate it against the
  // persisted original request. Absence remains compatible with legacy
  // executors; it is never misrepresented as verified coverage.
  const manifest = task?.metadata?.userRequirementManifest;
  if (manifest) {
    const integrity = verifyRequirementManifestIntegrity(
      manifest,
      task?.metadata?.originalUserRequest ?? task?.task
    );
    add("REQUIREMENT_MANIFEST_INTEGRITY", integrity.verified, integrity.reason);
    if (Array.isArray(result?.requirementCoverage)) {
      const coverage = verifyRequirementCoverage(manifest, result);
      add("REQUIREMENT_COVERAGE_VALID", coverage.verified, coverage.reason);
    }
  }

  const failures = checks.filter(item => !item.passed);
  return {
    passed: failures.length === 0,
    reviewer: "IRHCF Deterministic Quality Guardian",
    version: "1.0.0",
    checks,
    failures: failures.map(item => item.code),
    policy: {
      independentVerifierRequired: true,
      requiredArtifactsMustBeVerified: true,
      noProviderCalls: true,
      noAutomaticPromotion: true
    }
  };
}

module.exports = { reviewTaskQuality };
