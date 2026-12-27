"use strict";

const crypto = require("node:crypto");

const SAFE_ACTIONS = Object.freeze({
  LOCAL_READ: "local_read",
  AUTHORIZED_READ: "authorized_read",
  AUTHORIZED_WRITE: "authorized_write",
  BUILD_CANDIDATE: "build_candidate",
  RUN_TESTS: "run_tests",
  SECURITY_SCAN: "security_scan",
  NETWORK_DIAGNOSTICS: "network_diagnostics",
  PUBLIC_SATELLITE_READ: "public_satellite_read",
  AUTHORIZED_CAMERA_READ: "authorized_camera_read"
});

const BLOCKED_ACTION_PATTERNS = Object.freeze([
  /unauthori[sz]ed/, /bypass/, /exploit/, /credential.?theft/,
  /password.?reset/, /privilege.?escalation/, /covert.?surveillance/,
  /camera.?takeover/, /cctv.?takeover/, /paywall.?bypass/, /steal/, /ransom/
]);
const WRITE_ACTIONS = new Set([SAFE_ACTIONS.AUTHORIZED_WRITE, SAFE_ACTIONS.BUILD_CANDIDATE]);

function clean(value, max = 240) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}
function normalizeScopeList(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map(value => clean(value, 120).toLowerCase()).filter(Boolean))].sort();
}
function hasOwnerAuthorization(authorization, { resource, actorId, now }) {
  if (!authorization || authorization.status !== "approved") return false;
  if (clean(authorization.resource, 240) !== resource) return false;
  if (String(authorization.approvedBy) !== String(actorId)) return false;
  if (!clean(authorization.ownerId, 120)) return false;
  const expiry = Date.parse(authorization.expiresAt);
  return Number.isFinite(expiry) && expiry > now;
}
function hasExactApproval(approval, { action, resource, actorId, scopes, now }) {
  if (!approval || approval.status !== "approved") return false;
  if (clean(approval.action, 100).toLowerCase() !== action) return false;
  if (clean(approval.resource, 240) !== resource) return false;
  if (String(approval.approvedBy) !== String(actorId)) return false;
  const expiry = Date.parse(approval.expiresAt);
  if (!Number.isFinite(expiry) || expiry <= now) return false;
  const approvedScopes = normalizeScopeList(approval.scopes);
  return scopes.every(scope => approvedScopes.includes(scope));
}

function evaluateControlRequest(request = {}, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const action = clean(request.action, 100).toLowerCase();
  const resource = clean(request.resource, 240);
  const actorId = request.actorId == null ? "" : String(request.actorId);
  const requestedScopes = normalizeScopeList(request.requestedScopes);
  const grantedScopes = normalizeScopeList(request.grantedScopes);
  const deny = (code, reason) => ({ allowed: false, code, reason, action, resource });

  if (options.emergencyStop === true) return deny("EMERGENCY_STOP_ACTIVE", "The autonomy emergency stop is active.");
  if (!action || !resource || !actorId) return deny("REQUEST_CONTEXT_REQUIRED", "Action, resource and authenticated actor are required.");
  if (BLOCKED_ACTION_PATTERNS.some(pattern => pattern.test(action))) {
    return deny("PROHIBITED_ACTION", "This action attempts to bypass security or obtain access without authorization.");
  }
  if (!Object.values(SAFE_ACTIONS).includes(action)) return deny("ACTION_NOT_ALLOWLISTED", "No explicit policy exists for this action.");
  if (request.adapterAvailable !== true) return deny("ADAPTER_UNAVAILABLE", "No configured adapter is available for this action.");
  if (requestedScopes.some(scope => !grantedScopes.includes(scope))) {
    return deny("SCOPE_NOT_GRANTED", "The requested permissions exceed the scopes granted by the resource owner.");
  }

  if ([SAFE_ACTIONS.AUTHORIZED_READ, SAFE_ACTIONS.AUTHORIZED_WRITE, SAFE_ACTIONS.AUTHORIZED_CAMERA_READ].includes(action) &&
      !hasOwnerAuthorization(request.ownerAuthorization, { resource, actorId, now })) {
    return deny("OWNER_AUTHORIZATION_REQUIRED", "A current owner authorization bound to this exact resource is required.");
  }
  if ([SAFE_ACTIONS.AUTHORIZED_READ, SAFE_ACTIONS.AUTHORIZED_WRITE].includes(action) && requestedScopes.length === 0) {
    return deny("SCOPES_REQUIRED", "External resource operations must request at least one explicit scope.");
  }
  if (action === SAFE_ACTIONS.PUBLIC_SATELLITE_READ && request.dataLicenseVerified !== true) {
    return deny("DATA_LICENSE_NOT_VERIFIED", "Public satellite data source and usage terms must be verified.");
  }
  if (action === SAFE_ACTIONS.PUBLIC_SATELLITE_READ && !requestedScopes.includes("public:geospatial")) {
    return deny("GEOSPATIAL_SCOPE_REQUIRED", "Public satellite access requires an explicit public:geospatial scope.");
  }
  if (action === SAFE_ACTIONS.AUTHORIZED_CAMERA_READ && !requestedScopes.includes("camera:read")) {
    return deny("CAMERA_SCOPE_REQUIRED", "Camera access requires an explicit camera:read scope.");
  }
  if (WRITE_ACTIONS.has(action) && !hasExactApproval(request.approval, {
    action, resource, actorId, scopes: requestedScopes, now
  })) {
    return deny("EXACT_ACTION_APPROVAL_REQUIRED", "A current approval bound to this exact action, resource and scope is required.");
  }

  const estimatedCost = Number(request.estimatedCostRwf ?? 0);
  const availableBudget = Number(request.availableBudgetRwf ?? 0);
  if (!Number.isFinite(estimatedCost) || estimatedCost < 0 || !Number.isFinite(availableBudget) || availableBudget < 0) {
    return deny("INVALID_COST_CONTEXT", "Cost and budget values must be finite non-negative amounts.");
  }
  if (estimatedCost > 0 && (options.zeroCostMode !== false || options.paidSpendGuardReady !== true ||
      request.paidUsageApproved !== true || availableBudget < estimatedCost)) {
    return deny("COST_POLICY_BLOCKED", "Paid execution is blocked by the zero-cost or spending-limit policy.");
  }

  return {
    allowed: true,
    code: "AUTHORIZED_CONTROL_ALLOWED",
    controlId: "ctl_" + crypto.randomBytes(8).toString("hex"),
    action, resource, actorId, scopes: requestedScopes,
    approvalRequired: WRITE_ACTIONS.has(action),
    costRwf: estimatedCost,
    policy: {
      leastPrivilege: true,
      ownerAuthorizationRequired: [SAFE_ACTIONS.AUTHORIZED_READ, SAFE_ACTIONS.AUTHORIZED_WRITE, SAFE_ACTIONS.AUTHORIZED_CAMERA_READ].includes(action),
      noSecurityBypass: true,
      emergencyStopChecked: true,
      zeroCostDefault: options.zeroCostMode !== false
    }
  };
}

module.exports = { SAFE_ACTIONS, evaluateControlRequest, hasExactApproval, hasOwnerAuthorization, normalizeScopeList };
