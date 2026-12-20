"use strict";

const { analyzeCapabilityGaps } = require("./capability-gap-analyzer");

/**
 * Audits the built-in capability contract against persisted registrations.
 * Missing runtime evidence intentionally remains UNVERIFIED: registration is
 * not proof that a capability works in the deployed environment.
 */
function buildCapabilityAudit({ desired = [], registry = [], runtimeEvidence = [] } = {}) {
  const gaps = analyzeCapabilityGaps({ desired, registry, runtimeEvidence });
  const counts = gaps.reduce((result, gap) => {
    result[gap.gapType] = (result[gap.gapType] || 0) + 1;
    return result;
  }, {});
  return {
    generatedAt: new Date().toISOString(),
    source: {
      desired: "built_in_capability_contract",
      registry: "postgres_capabilities",
      runtimeEvidence: runtimeEvidence.length ? "provided_runtime_evidence" : "not_configured"
    },
    summary: {
      total: gaps.length,
      noGap: counts.NO_GAP || 0,
      missing: counts.MISSING_CAPABILITY || 0,
      unverified: counts.UNVERIFIED_CAPABILITY || 0,
      unavailable: counts.UNAVAILABLE_CAPABILITY || 0,
      degraded: counts.DEGRADED_CAPABILITY || 0,
      qualityOrDependency: counts.QUALITY_OR_DEPENDENCY_GAP || 0
    },
    gaps,
    claims: {
      runtimeHealthVerified: runtimeEvidence.length > 0,
      productionMutation: false,
      productionDeployment: false
    }
  };
}

module.exports = { buildCapabilityAudit };
