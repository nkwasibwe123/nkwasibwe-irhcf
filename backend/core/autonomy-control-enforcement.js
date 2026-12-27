"use strict";

const { SAFE_ACTIONS, evaluateControlRequest } = require("./autonomy-control-policy");
const { inferProjectType } = require("./project-autopilot");

const SOFTWARE_BUILD_TYPES = new Set([
  "software", "website", "web_app", "mobile_app", "desktop_app",
  "api_service", "browser_extension", "game", "ai_model",
  "data_pipeline", "plugin"
]);

/**
 * Authorize a candidate build inside the authenticated user's own IRHCF
 * workspace. The owner identity and granted scope are derived server-side
 * from the verified session; they are never accepted from request JSON.
 *
 * A short-lived exact approval is minted only when the user explicitly
 * confirms this candidate build in the same authenticated request. This
 * does not authorize deployment, external resources, paid usage or changes
 * to production.
 */
function authorizeCandidateBuild({
  actorId,
  capability,
  confirmed = false,
  adapterAvailable = false,
  emergencyStop = false,
  zeroCostMode = true,
  approvalTtlMs = 60_000,
  now = Date.now()
} = {}) {
  const actor = actorId == null ? "" : String(actorId).trim();
  const name = String(capability || "").trim().toLowerCase();
  if (!/^[1-9][0-9]{0,19}$/.test(actor) || !/^[a-z][a-z0-9_]{1,63}$/.test(name)) {
    return { allowed: false, code: "REQUEST_CONTEXT_REQUIRED", reason: "An authenticated owner and valid capability are required." };
  }
  if (confirmed !== true) {
    return { allowed: false, code: "EXPLICIT_CONFIRMATION_REQUIRED", reason: "Explicit confirmation is required before creating a candidate build." };
  }

  const resource = "workspace:" + actor + "/capability:" + name;
  const ttlMs = Math.max(1_000, Math.min(24 * 60 * 60 * 1000, Number(approvalTtlMs) || 60_000));
  const expiresAt = new Date(now + ttlMs).toISOString();
  const scopes = ["candidate:build"];
  const decision = evaluateControlRequest({
    action: SAFE_ACTIONS.BUILD_CANDIDATE,
    resource,
    actorId: actor,
    adapterAvailable: adapterAvailable === true,
    requestedScopes: scopes,
    // This grant is limited to the authenticated user's own IRHCF workspace.
    grantedScopes: scopes,
    ownerAuthorization: {
      status: "approved",
      resource,
      ownerId: actor,
      approvedBy: actor,
      expiresAt
    },
    approval: {
      status: "approved",
      action: SAFE_ACTIONS.BUILD_CANDIDATE,
      resource,
      approvedBy: actor,
      scopes,
      expiresAt
    },
    estimatedCostRwf: 0,
    availableBudgetRwf: 0,
    paidUsageApproved: false
  }, {
    now,
    emergencyStop: emergencyStop === true,
    zeroCostMode: zeroCostMode !== false,
    paidSpendGuardReady: false
  });
  return { ...decision, expiresAt };
}

/**
 * Gate the software-project intake paths (General Chat handoff and the
 * authenticated task API). Non-software tasks are deliberately unaffected.
 * Submitting a software build task is the user's explicit request for an
 * unpublished candidate; it never authorizes deployment or external writes.
 */
function authorizeSoftwareProjectTask({
  actorId,
  task,
  adapterAvailable = false,
  emergencyStop = false,
  zeroCostMode = true,
  now = Date.now()
} = {}) {
  const normalizedTask = String(task || "").toLowerCase();
  let projectType = inferProjectType(task);
  if (projectType === "general" && /e[- ]?commerce|storefront|online shop|shopping website|urubuga rw'ubucuruzi|app ya telefoni|mobile application/.test(normalizedTask)) {
    projectType = /app ya telefoni|mobile application/.test(normalizedTask) ? "mobile_app" : "web_app";
  }
  if (!SOFTWARE_BUILD_TYPES.has(projectType)) {
    return { allowed: true, notApplicable: true, projectType };
  }
  const capability = "project_" + projectType;
  const decision = authorizeCandidateBuild({
    actorId,
    capability,
    confirmed: true,
    adapterAvailable,
    emergencyStop,
    zeroCostMode,
    now
  });
  return { ...decision, projectType };
}

 
/**
 * Re-check the persisted policy envelope immediately before a queued
 * candidate task executes. This makes the emergency stop effective for
 * already-queued work as well as new submissions. Tasks predating this
 * control metadata remain on the legacy path; new server intake writes it.
 */
function revalidateCandidateBuildControl({
  actorId,
  control,
  adapterAvailable = false,
  emergencyStop = false,
  zeroCostMode = true,
  now = Date.now()
} = {}) {
  if (control == null) return { allowed: true, legacy: true };
  const actor = actorId == null ? "" : String(actorId).trim();
  const projectType = String(control.projectType || "").trim();
  const capability = "project_" + projectType;
  const scopes = Array.isArray(control.scopes) ? control.scopes : [];
  const expectedResource = "workspace:" + actor + "/capability:" + capability;
  if (!/^ctl_[a-f0-9]{16}$/.test(String(control.controlId || "")) ||
      control.action !== SAFE_ACTIONS.BUILD_CANDIDATE ||
      !SOFTWARE_BUILD_TYPES.has(projectType) ||
      control.resource !== expectedResource ||
      scopes.length !== 1 || scopes[0] !== "candidate:build") {
    return { allowed: false, code: "CONTROL_RECORD_INVALID", reason: "Persisted candidate authorization metadata is invalid." };
  }
  const decision = authorizeCandidateBuild({
    actorId: actor,
    capability,
    confirmed: true,
    adapterAvailable,
    emergencyStop,
    zeroCostMode,
    now
  });
  return decision.allowed ? { ...decision, controlId: control.controlId, revalidated: true } : decision;
}


/**
 * Validate an owner-issued, persisted approval before the self-improvement
 * worker builds an unpublished candidate from a proposal.
 */
function authorizeProposalBuild({
  actorId,
  capability,
  approval,
  adapterAvailable = false,
  emergencyStop = false,
  zeroCostMode = true,
  now = Date.now()
} = {}) {
  const actor = actorId == null ? "" : String(actorId).trim();
  const name = String(capability || "").trim().toLowerCase();
  const resource = "workspace:" + actor + "/capability:" + name;
  const scopes = Array.isArray(approval?.scopes) ? approval.scopes : [];
  if (!/^([1-9][0-9]{0,19})$/.test(actor) ||
      !/^[a-z][a-z0-9_]{1,63}$/.test(name) ||
      !/^ctl_[a-f0-9]{16}$/.test(String(approval?.controlId || "")) ||
      approval?.status !== "approved" ||
      approval?.action !== SAFE_ACTIONS.BUILD_CANDIDATE ||
      approval?.resource !== resource ||
      String(approval?.ownerId) !== actor ||
      String(approval?.approvedBy) !== actor ||
      scopes.length !== 1 || scopes[0] !== "candidate:build") {
    return { allowed: false, code: "EXACT_ACTION_APPROVAL_REQUIRED", reason: "A valid owner approval for this exact proposal build is required." };
  }
  return evaluateControlRequest({
    action: SAFE_ACTIONS.BUILD_CANDIDATE,
    resource,
    actorId: actor,
    adapterAvailable: adapterAvailable === true,
    requestedScopes: scopes,
    grantedScopes: scopes,
    ownerAuthorization: {
      status: "approved",
      resource,
      ownerId: actor,
      approvedBy: actor,
      expiresAt: approval.expiresAt
    },
    approval,
    estimatedCostRwf: 0,
    availableBudgetRwf: 0,
    paidUsageApproved: false
  }, {
    now,
    emergencyStop: emergencyStop === true,
    zeroCostMode: zeroCostMode !== false,
    paidSpendGuardReady: false
  });
}

module.exports = { authorizeCandidateBuild, authorizeSoftwareProjectTask, revalidateCandidateBuildControl, authorizeProposalBuild, SOFTWARE_BUILD_TYPES };
