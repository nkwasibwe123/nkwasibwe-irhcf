"use strict";

/**
 * Deterministic Central Intelligence preflight.
 * This module checks request clarity and declared capability availability
 * before execution. It never calls providers, tools, or external services.
 */

function normalize(value, max = 12000) {
  return String(value ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

function findClarificationNeed(task, intent = {}) {
  const text = normalize(task).toLowerCase();
  const type = String(intent?.classification?.type || "general").toLowerCase();

  if (!text) return { required: true, code: "EMPTY_REQUEST", question: "What would you like Nkwasibwe IRHCF to do?" };

  // A media action without a subject or target cannot produce a meaningful artifact.
  if (["image", "video", "audio"].includes(type)) {
    const action = /\b(create|make|generate|edit|design|draw|produce|render|kora|nkorera|shushanya|hindura|remba|curanga)\b/i.test(text);
    const hasSubject = /\b(of|about|showing|featuring|with|for|from|using|ya|rya|byerekeye|igaragaza|irimo|ifite)\b/i.test(text) ||
      /\b(person|people|man|woman|child|building|logo|song|music|voice|landscape|product|ifoto|umuntu|abantu|inyubako|indirimbo|umuziki|ijwi|ikirango)\b/i.test(text);
    if (action && !hasSubject) {
      return { required: true, code: "MEDIA_SUBJECT_MISSING", question: "Ni iki nyirizina ushaka ko iyo media igaragaza cyangwa ihindura?" };
    }
  }

  // High-impact verbs need a target to prevent acting on an inferred object.
  const highImpact = /\b(delete|remove permanently|transfer|pay|purchase|publish|send|deploy|grant access|gusiba|kwishyura|kohereza|gutangaza)\b/i.test(text);
  const hasTarget = /\b(this|that|these|those|the |my |to |from |for |iyi|iyo|aya|ayo|konti|dosiye|amakuru|umuntu|uwakiriye)\b/i.test(text);
  if (highImpact && !hasTarget) {
    return { required: true, code: "HIGH_IMPACT_TARGET_MISSING", question: "Ni ikihe kintu cyangwa konti ushaka ko iki gikorwa gikorerwaho?" };
  }

  return { required: false, code: "REQUEST_SUFFICIENTLY_CLEAR", question: null };
}

function assessPreflight({ task, intent = {}, capabilities = [], capabilityEvaluation = null, constraints = [] } = {}) {
  const request = normalize(task);
  const clarification = findClarificationNeed(request, intent);
  const missing = Array.isArray(capabilityEvaluation?.missing) ? capabilityEvaluation.missing : [];
  const discovery = Array.isArray(capabilityEvaluation?.discoveryRequired) ? capabilityEvaluation.discoveryRequired : [];
  const unavailable = [...missing, ...discovery].map(item => ({
    name: String(item?.name || "unknown").slice(0, 100),
    status: String(item?.status || "unknown").slice(0, 60)
  }));
  const zeroCost = (Array.isArray(constraints) ? constraints : []).includes("zero_cost");

  const blockers = [];
  if (clarification.required) blockers.push(clarification.code);
  if (unavailable.length) blockers.push("REQUIRED_CAPABILITY_NOT_CONFIRMED_AVAILABLE");

  return {
    version: "1.0.0",
    status: clarification.required ? "needs_clarification" : unavailable.length ? "capability_blocked" : "preflight_ready",
    requestValid: Boolean(request),
    clarification,
    requiredCapabilities: [...new Set((Array.isArray(capabilities) ? capabilities : []).map(value => String(value).slice(0, 100)))],
    unavailableCapabilities: unavailable,
    constraints: [...new Set((Array.isArray(constraints) ? constraints : []).map(value => String(value).slice(0, 80)))],
    providerPolicy: {
      paidFallbackAllowed: false,
      zeroCostConstraintDetected: zeroCost,
      unknownCostProviderAllowed: false
    },
    blockers,
    executionAuthorized: false,
    externalActionsAuthorized: false,
    completionClaimAllowed: false
  };
}

module.exports = { findClarificationNeed, assessPreflight };
