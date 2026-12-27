"use strict";

/**
 * HAND OF GOD external-access consent boundary.
 * A user grant is an upper bound, never a way to expand provider permissions.
 * Every grant is bound to one account and one resource; wildcard grants are forbidden.
 */
const crypto = require("node:crypto");

const POLICY_VERSION = "1.0.0";
const MAX_GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_APPROVAL_TTL_MS = 5 * 60 * 1000;

const SUPPORTED_SCOPES = Object.freeze([
  "read", "analyze", "create", "update", "publish", "deploy", "delete",
  "security_test", "device_control", "financial_action", "message_send",
  "camera_view", "network_admin"
]);
const SCOPE_SET = new Set(SUPPORTED_SCOPES);

const ACTION_SCOPE = Object.freeze({
  read: "read",
  analyze: "analyze",
  create: "create",
  update: "update",
  publish: "publish",
  deploy: "deploy",
  delete: "delete",
  security_test: "security_test",
  device_control: "device_control",
  financial_action: "financial_action",
  message_send: "message_send",
  camera_view: "camera_view",
  network_admin: "network_admin"
});

const HIGH_IMPACT_ACTIONS = new Set([
  "create", "update", "publish", "deploy", "delete", "security_test", "device_control", "financial_action", "message_send", "camera_view", "network_admin"
]);

function clean(value, max = 256) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

function validUserId(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function normalizeScopes(scopes) {
  if (!Array.isArray(scopes) || scopes.length < 1 || scopes.length > SUPPORTED_SCOPES.length) {
    throw Object.assign(new Error("Select at least one supported permission."), { code: "CONSENT_SCOPES_INVALID" });
  }
  const normalized = [...new Set(scopes.map(value => clean(value, 80).toLowerCase()))];
  if (normalized.some(scope => !SCOPE_SET.has(scope) || scope === "*" || scope.includes("*"))) {
    throw Object.assign(new Error("Wildcard or unsupported permissions are forbidden."), { code: "CONSENT_SCOPE_NOT_SUPPORTED" });
  }
  return normalized;
}

function createConsentGrant({
  ownerUserId, actorUserId, provider, connectedAccountId, resourceType, resourceId,
  requestedScopes, providerScopes, consentAccepted, resourceOwnershipVerified, now = Date.now(), expiresAt
} = {}) {
  const owner = validUserId(ownerUserId);
  const actor = validUserId(actorUserId);
  const platform = clean(provider, 60).toLowerCase();
  const accountId = clean(connectedAccountId, 180);
  const type = clean(resourceType, 80).toLowerCase();
  const id = clean(resourceId, 180);
  if (!owner || !actor || owner !== actor) {
    throw Object.assign(new Error("The authenticated resource owner must grant access."), { code: "CONSENT_OWNER_REQUIRED" });
  }
  if (!platform || !accountId || !type || !id || id === "*") {
    throw Object.assign(new Error("A specific connected account and resource are required."), { code: "CONSENT_RESOURCE_REQUIRED" });
  }
  if (consentAccepted !== true) {
    throw Object.assign(new Error("Explicit user consent is required."), { code: "CONSENT_NOT_ACCEPTED" });
  }
  if (resourceOwnershipVerified !== true) {
    throw Object.assign(new Error("The connected provider must verify access to this exact resource before a grant is activated."), { code: "VERIFIED_RESOURCE_OWNERSHIP_REQUIRED" });
  }
  const scopes = normalizeScopes(requestedScopes);
  const available = normalizeScopes(providerScopes);
  if (scopes.some(scope => !available.includes(scope))) {
    throw Object.assign(new Error("The provider token does not grant every requested permission."), { code: "PROVIDER_SCOPE_EXCEEDS_GRANT" });
  }
  const expiry = expiresAt == null ? now + MAX_GRANT_TTL_MS : Date.parse(expiresAt);
  if (!Number.isFinite(expiry) || expiry <= now || expiry > now + MAX_GRANT_TTL_MS) {
    throw Object.assign(new Error("Access grants must expire within 30 days."), { code: "CONSENT_EXPIRY_INVALID" });
  }
  return Object.freeze({
    grantId: crypto.randomUUID(),
    policyVersion: POLICY_VERSION,
    ownerUserId: owner,
    provider: platform,
    connectedAccountId: accountId,
    resourceType: type,
    resourceId: id,
    scopes: Object.freeze(scopes),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(expiry).toISOString(),
    revokedAt: null,
    status: "active"
  });
}

function revokeConsentGrant(grant, { actorUserId, now = Date.now() } = {}) {
  if (!grant || validUserId(actorUserId) !== validUserId(grant.ownerUserId)) {
    throw Object.assign(new Error("Only the granting owner may revoke this access."), { code: "CONSENT_OWNER_REQUIRED" });
  }
  if (grant.status !== "active" || grant.revokedAt) return grant;
  return Object.freeze({ ...grant, status: "revoked", revokedAt: new Date(now).toISOString() });
}

function evaluateConsentAction({
  grant, actorUserId, provider, connectedAccountId, resourceType, resourceId,
  action, providerScopes, resourceOwnershipVerified, approval, now = Date.now()
} = {}) {
  const deny = code => ({ allowed: false, code, policyVersion: POLICY_VERSION });
  const actor = validUserId(actorUserId);
  if (!actor) return deny("AUTHENTICATED_ACTOR_REQUIRED");
  if (!grant || grant.status !== "active" || grant.revokedAt || !Array.isArray(grant.scopes)) return deny("ACTIVE_CONSENT_GRANT_REQUIRED");
  if (actor !== validUserId(grant.ownerUserId)) return deny("CONSENT_OWNER_MISMATCH");
  const grantExpiry = Date.parse(grant.expiresAt);
  if (!Number.isFinite(grantExpiry) || grantExpiry <= now) return deny("CONSENT_GRANT_EXPIRED");
  if (clean(provider, 60).toLowerCase() !== grant.provider ||
      clean(connectedAccountId, 180) !== grant.connectedAccountId ||
      clean(resourceType, 80).toLowerCase() !== grant.resourceType ||
      clean(resourceId, 180) !== grant.resourceId) return deny("CONSENT_RESOURCE_MISMATCH");
  const normalizedAction = clean(action, 80).toLowerCase();
  const requiredScope = ACTION_SCOPE[normalizedAction];
  if (!requiredScope || !grant.scopes.includes(requiredScope)) return deny("CONSENT_SCOPE_MISSING");
  if (!Array.isArray(providerScopes) || !providerScopes.includes(requiredScope)) return deny("PROVIDER_PERMISSION_MISSING");
  if (resourceOwnershipVerified !== true) return deny("VERIFIED_RESOURCE_OWNERSHIP_REQUIRED");
  if (HIGH_IMPACT_ACTIONS.has(normalizedAction)) {
    const approvalIssuedAt = Date.parse(approval?.approvedAt);
    const approvalExpiry = Date.parse(approval?.expiresAt);
    const approvalConsumedAt = Date.parse(approval?.consumedAt);
    if (approval?.approved !== true ||
        !Number.isFinite(approvalConsumedAt) || approvalConsumedAt < approvalIssuedAt || approvalConsumedAt > now ||
        !Number.isFinite(approvalIssuedAt) || approvalIssuedAt > now || now - approvalIssuedAt > MAX_APPROVAL_TTL_MS ||
        validUserId(approval?.approverUserId) !== actor ||
        clean(approval?.grantId, 80) !== grant.grantId ||
        clean(approval?.action, 80).toLowerCase() !== normalizedAction ||
        clean(approval?.resourceId, 180) !== grant.resourceId ||
        !Number.isFinite(approvalExpiry) || approvalExpiry <= now ||
        approvalExpiry > approvalIssuedAt + MAX_APPROVAL_TTL_MS) {
      return deny("FRESH_OWNER_APPROVAL_REQUIRED");
    }
  }
  return {
    allowed: true,
    code: "AUTHORIZED",
    policyVersion: POLICY_VERSION,
    audit: {
      grantId: grant.grantId,
      actorUserId: actor,
      provider: grant.provider,
      connectedAccountId: grant.connectedAccountId,
      resourceType: grant.resourceType,
      resourceId: grant.resourceId,
      action: normalizedAction,
      evaluatedAt: new Date(now).toISOString()
    }
  };
}

module.exports = {
  POLICY_VERSION,
  MAX_GRANT_TTL_MS,
  MAX_APPROVAL_TTL_MS,
  SCOPES: SUPPORTED_SCOPES,
  ACTION_SCOPE,
  HIGH_IMPACT_ACTIONS,
  createConsentGrant,
  revokeConsentGrant,
  evaluateConsentAction
};
