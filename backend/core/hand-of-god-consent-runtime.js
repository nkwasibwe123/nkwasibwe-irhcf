"use strict";

/**
 * Owner Consent Runtime.
 * Issues bounded, expiring grants only after an authenticated owner approval.
 * It does not authenticate sessions or itself connect to external systems.
 */

const ACTIONS = Object.freeze([
  "read", "create", "update", "delete", "send", "publish",
  "run_authorized_test", "manage_project"
]);
const STATES = Object.freeze(["active", "revoked", "expired"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function identifier(value, field) {
  if (typeof value !== "string" || !ID.test(value.trim())) throw new TypeError(field + " must be a valid identifier");
  return value.trim();
}
function iso(value, field) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError(field + " must be a valid date");
  return date.toISOString();
}
function list(values, allowed, field) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 20) throw new TypeError(field + " must contain 1 to 20 values");
  const result = [...new Set(values.map((v) => {
    if (typeof v !== "string" || !allowed.includes(v)) throw new Error("Unsupported " + field + " value");
    return v;
  }))];
  return result;
}

function createConsentRuntime(options = {}) {
  const ownerId = identifier(options.ownerId, "ownerId");
  const now = typeof options.now === "function" ? options.now : () => new Date().toISOString();
  const grants = new Map();
  const audit = [];
  const maxDurationMs = Number.isInteger(options.maxDurationMs) ? options.maxDurationMs : 30 * 24 * 60 * 60 * 1000;

  function currentTime() {
    const value = new Date(now()).getTime();
    if (!Number.isFinite(value)) throw new TypeError("Clock must return a valid date");
    return value;
  }
  function log(event, grantId, actorId, details = {}) {
    audit.push(Object.freeze({
      sequence: audit.length + 1,
      event,
      grantId,
      actorId,
      at: new Date(currentTime()).toISOString(),
      details: Object.freeze({ ...details })
    }));
  }
  function getGrant(grantId) {
    return grants.get(identifier(grantId, "grantId")) || null;
  }

  function requestGrant(input = {}) {
    const grantId = identifier(input.grantId, "grantId");
    if (grants.has(grantId)) throw new Error("Grant identifier already exists");
    const requesterId = identifier(input.requesterId, "requesterId");
    const resource = identifier(input.resource, "resource");
    const actions = list(input.actions, ACTIONS, "actions");
    const scopes = list(input.scopes, ["self", "selected_project", "selected_files", "selected_account", "selected_device"], "scopes");
    if (scopes.includes("self") && scopes.length > 1) throw new Error("The self scope cannot be combined with other scopes");
    const expiresAt = iso(input.expiresAt, "expiresAt");
    const duration = new Date(expiresAt).getTime() - currentTime();
    if (duration <= 0 || duration > maxDurationMs) throw new RangeError("Grant expiry must be in the future and within the maximum duration");
    if (input.approvedBy !== ownerId || input.ownerApproved !== true) {
      const error = new Error("Explicit authenticated owner approval is required");
      error.code = "OWNER_APPROVAL_REQUIRED";
      throw error;
    }
    if (requesterId !== ownerId && input.delegatedBy !== ownerId) {
      throw new Error("Only the owner or an explicitly owner-delegated requester may request a grant");
    }
    if (!Array.isArray(input.targetIds) || input.targetIds.length < 1 || input.targetIds.length > 50) {
      throw new TypeError("targetIds must contain 1 to 50 explicit target identifiers");
    }
    const targetIds = input.targetIds.map((value) => identifier(value, "targetId"));
    if (new Set(targetIds).size !== targetIds.length) throw new Error("targetIds contains duplicates");
    const grant = Object.freeze({
      grantId, requesterId, resource, actions: Object.freeze(actions),
      scopes: Object.freeze(scopes),
      targetIds: Object.freeze(targetIds),
      createdAt: new Date(currentTime()).toISOString(),
      expiresAt,
      approvedBy: ownerId,
      state: "active"
    });
    if (scopes.some((scope) => scope !== "self") && grant.targetIds.length === 0) {
      throw new Error("Selected-resource scopes require explicit target IDs");
    }
    grants.set(grantId, grant);
    log("grant_issued", grantId, ownerId, { requesterId, resource, actions, scopes, expiresAt });
    return grant;
  }

  function authorize(input = {}) {
    const grant = getGrant(input.grantId);
    const requesterId = typeof input.requesterId === "string" && ID.test(input.requesterId.trim())
      ? input.requesterId.trim() : "unknown";
    if (!grant) {
      log("authorization_denied", "unknown", requesterId, { reason: "grant_not_found" });
      return Object.freeze({ allowed: false, reason: "grant_not_found" });
    }
    const time = currentTime();
    if (grant.state !== "active") {
      log("authorization_denied", grant.grantId, requesterId, { reason: "grant_not_active" });
      return Object.freeze({ allowed: false, reason: "grant_not_active" });
    }
    if (new Date(grant.expiresAt).getTime() <= time) {
      const expired = Object.freeze({ ...grant, state: "expired" });
      grants.set(grant.grantId, expired);
      log("grant_expired", grant.grantId, ownerId);
      log("authorization_denied", grant.grantId, requesterId, { reason: "grant_expired" });
      return Object.freeze({ allowed: false, reason: "grant_expired" });
    }
    const resource = identifier(input.resource, "resource");
    const targetId = identifier(input.targetId, "targetId");
    if (grant.requesterId !== requesterId || grant.resource !== resource ||
        !grant.actions.includes(input.action) || !grant.targetIds.includes(targetId)) {
      log("authorization_denied", grant.grantId, requesterId, {
        reason: "scope_mismatch",
        resource,
        action: typeof input.action === "string" ? input.action.slice(0, 80) : "invalid",
        targetId
      });
      return Object.freeze({ allowed: false, reason: "scope_mismatch" });
    }
    log("authorization_granted", grant.grantId, requesterId, {
      resource, action: input.action, targetId
    });
    return Object.freeze({ allowed: true, grantId: grant.grantId, expiresAt: grant.expiresAt });
  }

  function revoke(grantIdValue, actorIdValue, reason) {
    const grantId = identifier(grantIdValue, "grantId");
    const actorId = identifier(actorIdValue, "actorId");
    if (actorId !== ownerId) throw new Error("Only the owner may revoke owner consent grants");
    const grant = grants.get(grantId);
    if (!grant) return false;
    if (grant.state !== "active") return false;
    const updated = Object.freeze({ ...grant, state: "revoked", revokedAt: new Date(currentTime()).toISOString() });
    grants.set(grantId, updated);
    log("grant_revoked", grantId, actorId, { reason: typeof reason === "string" ? reason.slice(0, 300) : "" });
    return true;
  }

  function listGrants() {
    const time = currentTime();
    return [...grants.values()].map((grant) => {
      if (grant.state === "active" && new Date(grant.expiresAt).getTime() <= time) {
        const expired = Object.freeze({ ...grant, state: "expired" });
        grants.set(grant.grantId, expired);
        log("grant_expired", grant.grantId, ownerId);
        return expired;
      }
      return grant;
    });
  }
  function getAuditLog(afterSequence = 0) {
    if (!Number.isInteger(afterSequence) || afterSequence < 0) throw new RangeError("afterSequence must be non-negative");
    return audit.filter((entry) => entry.sequence > afterSequence);
  }

  return Object.freeze({ requestGrant, authorize, revoke, getGrant, listGrants, getAuditLog, getActions: () => ACTIONS, getStates: () => STATES });
}

module.exports = { ACTIONS, STATES, createConsentRuntime };
