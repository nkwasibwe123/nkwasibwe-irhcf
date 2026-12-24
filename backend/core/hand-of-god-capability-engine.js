"use strict";

/**
 * HAND OF GOD capability expansion engine.
 * Missing integrations trigger research/build/sandbox/test planning, never
 * authentication bypass or unauthorized control of third-party systems.
 */
const { buildTechnologyIntelligencePlan, ACCESS_STATES, TARGET_CLASSES } =
  require("./technology-intelligence-planner");
const { buildCapabilityExpansionPlan } = require("../capabilities/discovery");

const MODES = Object.freeze({
  USE_EXISTING: "USE_EXISTING",
  DISCOVER_PUBLIC_ROUTE: "DISCOVER_PUBLIC_ROUTE",
  REQUEST_AUTHORIZATION: "REQUEST_AUTHORIZATION",
  BUILD_MISSING_TOOL: "BUILD_MISSING_TOOL",
  RESTRICTED_RESEARCH_ONLY: "RESTRICTED_RESEARCH_ONLY"
});

function normalizeCapabilities(items) {
  return [...new Set((Array.isArray(items) ? items : [])
    .map(value => String(value || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""))
    .filter(Boolean))];
}

function buildHandOfGodPlan(request = {}, environment = {}) {
  const target = request.target || request.system || request.name || request.goal;
  const technology = buildTechnologyIntelligencePlan({
    name: target,
    targetClass: request.targetClass || TARGET_CLASSES.GENERAL_TECHNOLOGY,
    purpose: request.purpose || request.goal || "complete the owner's requested task",
    requestedMode: request.mode || "execute"
  }, {
    isPublic: environment.isPublic === true,
    ownerAuthorized: environment.ownerAuthorized === true,
    accessDenied: environment.accessDenied === true
  });

  const available = normalizeCapabilities(environment.availableCapabilities);
  const missing = normalizeCapabilities(request.requiredCapabilities)
    .filter(capability => !available.includes(capability));

  const accessGranted = [
    ACCESS_STATES.PUBLIC,
    ACCESS_STATES.OWNER_AUTHORIZED
  ].includes(technology.accessState);

  let mode;
  if (technology.accessState === ACCESS_STATES.RESTRICTED_CONTROL) {
    mode = MODES.RESTRICTED_RESEARCH_ONLY;
  } else if (!accessGranted) {
    mode = environment.officialAccessRoute
      ? MODES.REQUEST_AUTHORIZATION
      : MODES.DISCOVER_PUBLIC_ROUTE;
  } else if (missing.length) {
    mode = MODES.BUILD_MISSING_TOOL;
  } else {
    mode = MODES.USE_EXISTING;
  }

  const expansionPlans = missing.map(capability =>
    buildCapabilityExpansionPlan({
      requestedCapability: capability,
      reason: "HAND OF GOD identified a missing capability while planning the owner's task.",
      executesCode: true
    })
  );

  return {
    product: "HAND_OF_GOD",
    mode,
    technology,
    capabilityAssessment: {
      available,
      missing,
      expansionPlans,
      buildInIsolatedSandbox: true,
      runTestsBeforeUse: true,
      requireSecurityReview: true,
      automaticProductionPromotion: false
    },
    execution: {
      mayResearchPublicInformation: true,
      mayUseOwnerAuthorizedIntegrations: accessGranted && technology.canIntegrate,
      mayBypassAuthentication: false,
      mayEvadeAccessControls: false,
      mayControlRestrictedSystems: false,
      requiresOwnerApprovalForHighImpactActions: true,
      mustVerifyCompletion: true
    },
    nextAction: mode === MODES.REQUEST_AUTHORIZATION
      ? "Prepare the official access request for owner review, and continue with public alternatives."
      : mode === MODES.DISCOVER_PUBLIC_ROUTE
        ? "Discover public documentation, datasets, standards, and official integration or access-request routes."
        : mode === MODES.BUILD_MISSING_TOOL
          ? "Research and build missing tools in an isolated sandbox, test and security-review them before use."
          : mode === MODES.RESTRICTED_RESEARCH_ONLY
            ? "Continue with public safety, threat-intelligence and educational research only."
            : "Use the available approved capabilities, verify each result, and record audit evidence."
  };
}

module.exports = { MODES, normalizeCapabilities, buildHandOfGodPlan };
