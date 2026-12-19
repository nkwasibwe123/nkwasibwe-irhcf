"use strict";

/**
 * Enforces explicit, evidence-backed coverage of every persisted user request
 * requirement before a task may be marked complete.
 */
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

module.exports = { verifyRequirementCoverage };
