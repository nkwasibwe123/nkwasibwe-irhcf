"use strict";

/**
 * Deep capability engineering standard.
 *
 * This is an acceptance framework, not a claim that IRHCF already implements
 * every software product. New domains are discoverable and extensible; every
 * shipped capability must be measured against evidence, not marketing claims.
 */
const CAPABILITY_DOMAINS = Object.freeze([
  "web_search", "metasearch", "ai_models", "ai_agents", "software_engineering",
  "devops_cloud", "databases_data", "research_knowledge", "image_design",
  "video_motion", "audio_music_voice", "3d_spatial", "documents_office",
  "browser_automation", "communications_messaging", "social_community",
  "commerce_payments", "security_privacy_identity", "mobile_apps",
  "education_learning", "health_wellness", "finance_accounting",
  "maps_geospatial", "science_simulation", "gaming_interactive",
  "iot_robotics", "accessibility_localization", "workflow_productivity",
  "file_storage_transfer", "operating_systems"
]);

const QUALITY_DIMENSIONS = Object.freeze([
  "functional_completeness", "correctness", "edge_case_coverage",
  "performance_latency", "reliability_recovery", "security_threat_model",
  "privacy_data_governance", "accessibility_localization",
  "interoperability_standards", "scalability_resource_limits",
  "offline_degraded_operation", "observability_auditability",
  "maintainability_upgradeability", "cost_transparency",
  "documentation_operability", "user_experience"
]);

const clean = (value, max = 160) => String(value ?? "").trim().slice(0, max);
const slug = value => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

function buildDeepAcceptancePlan({ domain, capability, userGoal, constraints = [] } = {}) {
  const normalizedDomain = slug(domain);
  if (!CAPABILITY_DOMAINS.includes(normalizedDomain)) {
    throw Object.assign(new Error("Unknown capability domain; propose and review a domain before implementation."), {
      code: "CAPABILITY_DOMAIN_UNKNOWN"
    });
  }
  const normalizedCapability = slug(capability);
  if (!normalizedCapability) throw new Error("A capability identifier is required.");
  const goal = clean(userGoal, 2000);
  if (!goal) throw new Error("A measurable user goal is required.");

  return {
    domain: normalizedDomain,
    capability: normalizedCapability,
    userGoal: goal,
    constraints: Array.isArray(constraints) ? constraints.slice(0, 30).map(v => clean(v, 300)).filter(Boolean) : [],
    qualityDimensions: [...QUALITY_DIMENSIONS],
    requiredEvidence: [
      "Five or more distinct comparable products where the market has five viable products; document if fewer exist.",
      "Primary-source documentation and current checked dates for product claims.",
      "Feature-by-feature parity matrix with limitations and licensing compatibility.",
      "Reproducible baseline and candidate benchmarks on the same hardware, inputs and conditions.",
      "Unit, integration, end-to-end, adversarial, regression and failure-recovery tests.",
      "Security threat model, privacy/data-flow review and dependency/license audit.",
      "Resource and cost measurements, including a low-resource operating mode.",
      "Accessibility, localization and offline/degraded-mode verification.",
      "Operational runbook, telemetry, rollback plan and user-facing limitations."
    ],
    releaseRule: "No release claim without passing evidence for every applicable quality dimension; unresolved dimensions remain explicit blockers.",
    noUniversalSuperiorityClaim: true
  };
}

function evaluateDeepEvidence({ plan, evidence = [] } = {}) {
  if (!plan || !Array.isArray(plan.qualityDimensions)) throw new Error("A valid deep acceptance plan is required.");
  const records = Array.isArray(evidence) ? evidence : [];
  const covered = new Set(records
    .filter(item => item && item.passed === true && typeof item.dimension === "string")
    .map(item => slug(item.dimension)));
  const missing = plan.qualityDimensions.filter(dimension => !covered.has(dimension));
  const benchmark = records.some(item => item?.passed === true && item?.dimension === "comparative_benchmark" && Number(item?.sampleCount) >= 30);
  const security = covered.has("security_threat_model") && covered.has("privacy_data_governance");
  return {
    passed: missing.length === 0 && benchmark && security,
    coveredDimensions: plan.qualityDimensions.filter(dimension => covered.has(dimension)),
    missingDimensions: missing,
    comparativeBenchmarkPassed: benchmark,
    securityAndPrivacyPassed: security,
    blockers: [
      ...missing.map(dimension => "MISSING_EVIDENCE:" + dimension),
      ...(benchmark ? [] : ["COMPARATIVE_BENCHMARK_NOT_PROVEN"]),
      ...(security ? [] : ["SECURITY_PRIVACY_NOT_PROVEN"])
    ]
  };
}

module.exports = { CAPABILITY_DOMAINS, QUALITY_DIMENSIONS, buildDeepAcceptancePlan, evaluateDeepEvidence };
