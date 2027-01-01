"use strict";

const crypto = require("crypto");
const { buildUserRequirementManifest } = require("./request-capability-planner");

/**
 * Enforces explicit, evidence-backed coverage of every persisted user request
 * requirement before a task may be marked complete.
 */
function verifyRequirementManifestIntegrity(manifest, originalTask) {
  if (!manifest || typeof manifest !== "object" ||
      !Array.isArray(manifest.requirements) || !manifest.requirements.length) {
    return { verified: false, reason: "The persisted requirement manifest is missing or empty." };
  }
  if (typeof manifest.sourceText !== "string" ||
      typeof manifest.sourceSha256 !== "string" ||
      !Number.isInteger(manifest.sourceLength)) {
    return { verified: false, reason: "The persisted requirement manifest is missing its source integrity fields." };
  }
  const digest = crypto.createHash("sha256")
    .update(manifest.sourceText, "utf8")
    .digest("hex");
  const expected = buildUserRequirementManifest(manifest.sourceText);
  const requirementsMatch = manifest.requirementCount === expected.requirementCount &&
    manifest.requirements.length === expected.requirements.length &&
    manifest.requirements.every((item, index) =>
      item?.id === expected.requirements[index].id &&
      item?.sourceSegment === expected.requirements[index].sourceSegment
    );
  const verified = digest === manifest.sourceSha256 &&
    manifest.sourceLength === manifest.sourceText.length &&
    typeof originalTask === "string" &&
    originalTask === manifest.sourceText &&
    requirementsMatch;
  return {
    verified,
    reason: verified
      ? "The manifest matches the original request, SHA-256 digest, and complete source-derived requirement list."
      : "The manifest does not match the original request, digest, or complete source-derived requirement list."
  };
}

function verifyRequirementCoverage(manifest, result) {
  if (!manifest || !Array.isArray(manifest.requirements) || !manifest.requirements.length) {
    return { verified: false, reason: "The durable user requirement manifest is missing." };
  }
  const coverage = result?.requirementCoverage;
  if (!Array.isArray(coverage)) {
    return {
      verified: false,
      reason: "The result has no structured requirementCoverage evidence; refusing to silently omit user requirements.",
      missing: manifest.requirements.map(item => item.id)
    };
  }
  const byId = new Map();
  const duplicateIds = [];
  for (const item of coverage) {
    if (item && typeof item.id === "string") {
      if (byId.has(item.id)) duplicateIds.push(item.id);
      else byId.set(item.id, item);
    }
  }
  const missing = [];
  const blocked = [];
  const invalidEvidence = [];
  for (const requirement of manifest.requirements) {
    const item = byId.get(requirement.id);
    if (!item) {
      missing.push(requirement.id);
      continue;
    }
    if (item.status !== "IMPLEMENTED") {
      blocked.push({ id: requirement.id, status: String(item.status || "MISSING") });
      continue;
    }
    const evidence = typeof item.evidence === "string" ? item.evidence.trim() : "";
    if (!evidence) invalidEvidence.push(requirement.id);
  }
  const unexpected = [...byId.keys()].filter(id => !manifest.requirements.some(item => item.id === id));
  const verified = !missing.length && !blocked.length && !invalidEvidence.length && !unexpected.length && !duplicateIds.length;
  return {
    verified,
    reason: verified
      ? "Every original user requirement has an IMPLEMENTED status and non-empty evidence."
      : "Requirement coverage is incomplete; missing, blocked, or evidence-free requirements must be repaired before completion.",
    summary: {
      required: manifest.requirements.length,
      implemented: manifest.requirements.length - missing.length - blocked.length - invalidEvidence.length,
      missing,
      blocked,
      invalidEvidence,
      unexpected,
      duplicateIds
    }
  };
}

module.exports = { verifyRequirementCoverage, verifyRequirementManifestIntegrity };
