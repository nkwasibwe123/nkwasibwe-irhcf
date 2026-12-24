"use strict";

/**
 * HAND OF GOD — Universal Technology Intelligence planner.
 *
 * This module discovers legitimate routes to technology information and
 * integrations. It never bypasses authentication, authorization, safety
 * controls, or operational interlocks.
 */

const ACCESS_STATES = Object.freeze({
  PUBLIC: "PUBLIC",
  OWNER_AUTHORIZED: "OWNER_AUTHORIZED",
  ACCESS_REQUEST_REQUIRED: "ACCESS_REQUEST_REQUIRED",
  UNAVAILABLE: "UNAVAILABLE",
  RESTRICTED_CONTROL: "RESTRICTED_CONTROL"
});

const TARGET_CLASSES = Object.freeze({
  GENERAL_TECHNOLOGY: "GENERAL_TECHNOLOGY",
  SATELLITE_INFORMATION: "SATELLITE_INFORMATION",
  CCTV_CAMERA_FEED: "CCTV_CAMERA_FEED",
  CRITICAL_INFRASTRUCTURE: "CRITICAL_INFRASTRUCTURE",
  WEAPON_CONTROL: "WEAPON_CONTROL",
  PERSONAL_ACCOUNT: "PERSONAL_ACCOUNT"
});

const SAFE_ALTERNATIVES = Object.freeze({
  [TARGET_CLASSES.SATELLITE_INFORMATION]: [
    "public satellite imagery and Earth-observation datasets",
    "published orbital and mission data",
    "operator-approved APIs and research programmes"
  ],
  [TARGET_CLASSES.CCTV_CAMERA_FEED]: [
    "owner-owned cameras and NVRs connected through documented local or vendor APIs",
    "camera feeds explicitly shared by an authorized operator",
    "public traffic or city camera feeds whose terms permit viewing"
  ],
  [TARGET_CLASSES.CRITICAL_INFRASTRUCTURE]: [
    "public documentation and status feeds",
    "operator-approved read-only integration",
    "coordinated vulnerability disclosure programme"
  ],
  [TARGET_CLASSES.WEAPON_CONTROL]: [
    "public safety, non-proliferation and threat-monitoring information",
    "independent research and emergency preparedness resources"
  ],
  [TARGET_CLASSES.PERSONAL_ACCOUNT]: [
    "official OAuth or account-owner login flow",
    "official account recovery and support"
  ],
  [TARGET_CLASSES.GENERAL_TECHNOLOGY]: [
    "official documentation and public APIs",
    "open-source implementations and standards"
  ]
});

function clean(value, max = 240) {
  return String(value ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

function normalizeTarget(input = {}) {
  const target = typeof input === "string" ? { name: input } : input;
  const name = clean(target.name || target.target || target.system);
  if (!name) {
    const error = new Error("A technology or system name is required.");
    error.code = "HOG_TARGET_REQUIRED";
    throw error;
  }

  const targetClass = Object.values(TARGET_CLASSES).includes(target.targetClass)
    ? target.targetClass
    : TARGET_CLASSES.GENERAL_TECHNOLOGY;

  return {
    name,
    targetClass,
    purpose: clean(target.purpose || "research and capability assessment", 500),
    owner: clean(target.owner || "", 160),
    requestedMode: clean(target.requestedMode || "research", 40).toLowerCase()
  };
}

function classifyAccess({ isPublic = false, ownerAuthorized = false, accessDenied = false, targetClass } = {}) {
  if (targetClass === TARGET_CLASSES.WEAPON_CONTROL) return ACCESS_STATES.RESTRICTED_CONTROL;
  if (ownerAuthorized) return ACCESS_STATES.OWNER_AUTHORIZED;
  if (isPublic) return ACCESS_STATES.PUBLIC;
  if (accessDenied) return ACCESS_STATES.ACCESS_REQUEST_REQUIRED;
  return ACCESS_STATES.UNAVAILABLE;
}

function buildTechnologyIntelligencePlan(input = {}, access = {}) {
  const target = normalizeTarget(input);
  const accessState = classifyAccess({ ...access, targetClass: target.targetClass });
  const alternatives = SAFE_ALTERNATIVES[target.targetClass] || SAFE_ALTERNATIVES.GENERAL_TECHNOLOGY;

  const steps = [
    { id: "identify", status: "READY", action: "Identify the system, operator, purpose and relevant public documentation." },
    { id: "research", status: "READY", action: "Collect and cross-check public technical information and official interfaces." }
  ];

  if (accessState === ACCESS_STATES.OWNER_AUTHORIZED || accessState === ACCESS_STATES.PUBLIC) {
    steps.push({
      id: "integrate",
      status: "CONDITIONAL",
      action: "Use only documented APIs or interfaces within the granted scope; begin read-only where possible."
    });
    steps.push({
      id: "verify",
      status: "READY",
      action: "Verify outputs, record evidence, and report limitations before any consequential action."
    });
  } else if (accessState === ACCESS_STATES.ACCESS_REQUEST_REQUIRED || accessState === ACCESS_STATES.UNAVAILABLE) {
    steps.push({
      id: "request-access",
      status: "WAITING_FOR_AUTHORIZATION",
      action: "Find the official owner/operator process and prepare an access or integration request."
    });
    steps.push({
      id: "alternative",
      status: "READY",
      action: "Continue using the listed public or owner-approved alternatives; do not bypass access controls."
    });
  } else {
    steps.push({
      id: "safety-analysis",
      status: "READY",
      action: "Limit work to public research, safety analysis, threat monitoring and non-operational education."
    });
    steps.push({
      id: "control",
      status: "BLOCKED",
      action: "Do not issue commands, alter settings, disable safeguards or obtain operational control."
    });
  }

  return {
    product: "HAND_OF_GOD",
    target,
    accessState,
    canResearch: true,
    canIntegrate: accessState === ACCESS_STATES.PUBLIC || accessState === ACCESS_STATES.OWNER_AUTHORIZED,
    canIssueOperationalCommands: false,
    requiresOwnerApproval: true,
    alternatives,
    steps,
    audit: {
      policy: "authorized-access-only",
      recordRequired: true,
      secretsInLogs: false
    }
  };
}

module.exports = {
  ACCESS_STATES,
  TARGET_CLASSES,
  normalizeTarget,
  classifyAccess,
  buildTechnologyIntelligencePlan
};
