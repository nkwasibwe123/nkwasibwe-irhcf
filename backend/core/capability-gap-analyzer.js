"use strict";

const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));
const keyOf = (value) => String(value || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

function scoreGap(gap = {}) {
  const userValue = clamp(gap.userValue ?? 3, 1, 5);
  const frequency = clamp(gap.frequency ?? 3, 1, 5);
  const severity = clamp(gap.severity ?? 3, 1, 5);
  const confidence = clamp(gap.confidence ?? 0.5, 0, 1);
  const effort = Math.max(1, clamp(gap.effort ?? 3, 1, 5));
  const recurringCostFactor = Math.max(1, clamp(gap.recurringCostFactor ?? 1, 1, 5));
  const riskFactor = Math.max(1, clamp(gap.riskFactor ?? 1, 1, 5));
  return Number(((userValue * frequency * severity * confidence) /
    (effort * recurringCostFactor * riskFactor)).toFixed(4));
}

function analyzeCapabilityGaps({ desired = [], registry = [], runtimeEvidence = [] } = {}) {
  const registered = new Map(registry.map((item) => [keyOf(item.key || item.name), item]));
  const runtime = new Map(runtimeEvidence.map((item) => [keyOf(item.key || item.name), item]));
  const results = [];

  for (const item of desired) {
    const key = keyOf(item.key || item.name);
    if (!key) continue;
    const local = registered.get(key);
    const observed = runtime.get(key);
    const coverage = !local ? "absent" : (local.enabled === false ? "partial" : "present");
    let operationalStatus = "unverified";
    if (observed?.verified === true && observed?.healthy === true) operationalStatus = "verified";
    else if (observed?.healthy === false || observed?.verified === true) operationalStatus = "degraded";
    else if (observed?.available === false) operationalStatus = "unavailable";

    const qualityGaps = Array.isArray(item.acceptanceCriteria)
      ? item.acceptanceCriteria.filter((criterion) => {
          const result = (observed?.criteria || []).find((entry) => entry.id === criterion.id);
          return !result || result.passed !== true;
        }).map((criterion) => criterion.id)
      : [];
    const dependencyGaps = (item.dependencies || []).filter((dependency) => {
      const result = (observed?.dependencies || []).find((entry) => entry.name === dependency.name);
      return !result || result.ready !== true;
    }).map((dependency) => dependency.name);

    const gapType = !local ? "MISSING_CAPABILITY" :
      operationalStatus === "unavailable" ? "UNAVAILABLE_CAPABILITY" :
      operationalStatus === "degraded" ? "DEGRADED_CAPABILITY" :
      operationalStatus === "unverified" ? "UNVERIFIED_CAPABILITY" :
      (qualityGaps.length || dependencyGaps.length) ? "QUALITY_OR_DEPENDENCY_GAP" : "NO_GAP";
    const result = {
      key, name: item.name || key, category: item.category || "uncategorized",
      coverage, operationalStatus, gapType, qualityGaps, dependencyGaps,
      risk: item.risk || "medium",
      userValue: item.userValue ?? 3, frequency: item.frequency ?? 3,
      severity: item.severity ?? 3, confidence: item.confidence ?? 0.5,
      effort: item.effort ?? 3, recurringCostFactor: item.recurringCostFactor ?? 1,
      riskFactor: item.riskFactor ?? 1,
      evidence: {
        catalog: item.evidence || [],
        registry: local ? { name: local.name, enabled: local.enabled, version: local.version || null } : null,
        runtime: observed ? { verified: observed.verified === true, healthy: observed.healthy === true, checkedAt: observed.checkedAt || null } : null
      },
      nextAction: gapType === "MISSING_CAPABILITY" ? "research_and_specify" :
        gapType === "UNVERIFIED_CAPABILITY" ? "run_runtime_verification" :
        gapType === "UNAVAILABLE_CAPABILITY" ? "diagnose_dependency_or_provider" :
        gapType === "DEGRADED_CAPABILITY" ? "reproduce_and_repair" :
        gapType === "QUALITY_OR_DEPENDENCY_GAP" ? "close_acceptance_or_dependency_gaps" : "monitor"
    };
    result.priorityScore = scoreGap(result);
    results.push(result);
  }

  return results.sort((a, b) => b.priorityScore - a.priorityScore || a.key.localeCompare(b.key));
}

module.exports = { keyOf, scoreGap, analyzeCapabilityGaps };
