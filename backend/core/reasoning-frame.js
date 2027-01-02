"use strict";

/**
 * Central Intelligence reasoning contract.
 *
 * This module creates an auditable decision frame, not hidden chain-of-thought.
 * It records the task, assumptions that still need evidence, decision gates,
 * uncertainty, and stop conditions. It performs no provider calls or actions.
 */

function normalizeText(value, max = 12000) {
  return String(value ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

function buildReasoningFrame({ task, classification = {}, constraints = [], riskFlags = [], capabilities = [] } = {}) {
  const request = normalizeText(task);
  if (!request) throw new Error("A non-empty task is required to build a reasoning frame.");

  const risks = [...new Set((Array.isArray(riskFlags) ? riskFlags : []).map(value => normalizeText(value, 80).toLowerCase()).filter(Boolean))];
  const limits = [...new Set((Array.isArray(constraints) ? constraints : []).map(value => normalizeText(value, 80).toLowerCase()).filter(Boolean))];
  const requiredCapabilities = [...new Set((Array.isArray(capabilities) ? capabilities : []).map(value => normalizeText(value, 100).toLowerCase()).filter(Boolean))];

  const stopConditions = [
    "Required capability is unavailable or its real behavior is not verified.",
    "Evidence contradicts a material requirement or remains insufficient.",
    "A requested external side effect lacks explicit, current authorization.",
    "The action would violate a privacy, security, or zero-cost constraint."
  ];
  if (risks.length) stopConditions.push("High-impact risk requires owner approval before any side effect.");

  return {
    version: "1.0.0",
    mode: "auditable_decision_frame",
    task: request,
    objective: {
      type: normalizeText(classification.type || "general", 80),
      confidence: Number.isFinite(Number(classification.confidence)) ? Math.max(0, Math.min(1, Number(classification.confidence))) : 0,
      reason: normalizeText(classification.reason || "No classification rationale supplied.", 500)
    },
    knownInputs: {
      explicitRequest: request,
      constraints: limits,
      riskFlags: risks,
      requiredCapabilities
    },
    assumptions: [],
    unknowns: [
      "Whether every required capability is configured and currently available.",
      "Whether the eventual result satisfies each user requirement.",
      "Whether independent verification evidence will be obtainable."
    ],
    decisionGates: [
      { id: "G1", name: "Requirement clarity", passWhen: "The requested outcome and acceptance criteria are sufficiently clear." },
      { id: "G2", name: "Capability fit", passWhen: "Every required capability is backed by an available implementation." },
      { id: "G3", name: "Policy and cost", passWhen: "Privacy, authorization, and zero-cost constraints are satisfied." },
      { id: "G4", name: "Independent verification", passWhen: "The output has evidence from a verifier independent of the generator." }
    ],
    uncertainty: {
      level: risks.length || limits.includes("privacy_sensitive") ? "elevated" : "unknown_until_evidence",
      confidence: 0,
      reason: "No execution evidence has been supplied; confidence must not be inferred from a plan."
    },
    stopConditions,
    executionAuthorized: false,
    completionClaimAllowed: false
  };
}

function assessReasoningFrame(frame, evidence = {}) {
  if (!frame || frame.mode !== "auditable_decision_frame" || !Array.isArray(frame.decisionGates)) {
    return { ready: false, status: "invalid_frame", failedGates: ["FRAME_VALIDITY"], reason: "A valid reasoning frame is required." };
  }
  const checks = [
    ["G1", evidence.requirementsClear === true],
    ["G2", evidence.capabilitiesVerified === true],
    ["G3", evidence.policyAndCostApproved === true],
    ["G4", evidence.independentVerification === true]
  ];
  const failedGates = checks.filter(([, passed]) => !passed).map(([id]) => id);
  const ready = failedGates.length === 0;
  return {
    ready,
    status: ready ? "evidence_gates_passed" : "blocked_pending_evidence",
    failedGates,
    reason: ready
      ? "All reasoning gates have explicit evidence."
      : "Do not execute or claim completion until every failed gate has evidence."
  };
}

module.exports = { buildReasoningFrame, assessReasoningFrame };
