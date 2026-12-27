"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createConsentGrant, revokeConsentGrant, evaluateConsentAction
} = require("./external-access-consent");

const NOW = Date.parse("2026-12-27T12:00:00.000Z");
function grant(overrides = {}) {
  return createConsentGrant({
    ownerUserId: 7, actorUserId: 7, provider: "github",
    connectedAccountId: "gh-connection-1", resourceType: "repository",
    resourceId: "owner/project", requestedScopes: ["read", "security_test", "deploy"],
    providerScopes: ["read", "security_test", "deploy"],
    consentAccepted: true, resourceOwnershipVerified: true, now: NOW, expiresAt: new Date(NOW + 60_000).toISOString(),
    ...overrides
  });
}
function input(g, overrides = {}) {
  return {
    grant: g, actorUserId: 7, provider: "github",
    connectedAccountId: "gh-connection-1", resourceType: "repository",
    resourceId: "owner/project", action: "read",
    providerScopes: ["read", "security_test", "deploy"],
    resourceOwnershipVerified: true, now: NOW, ...overrides
  };
}

test("grant is owner-bound, account-bound, resource-bound and time-limited", () => {
  const g = grant();
  assert.equal(g.ownerUserId, 7);
  assert.equal(g.resourceId, "owner/project");
  assert.deepEqual([...g.scopes], ["read", "security_test", "deploy"]);
  assert.equal(evaluateConsentAction(input(g)).allowed, true);
});

test("no implicit, wildcard, unconsented or provider-escalating grants", () => {
  assert.throws(() => grant({ consentAccepted: false }), { code: "CONSENT_NOT_ACCEPTED" });
  assert.throws(() => grant({ resourceOwnershipVerified: false }), { code: "VERIFIED_RESOURCE_OWNERSHIP_REQUIRED" });
  assert.throws(() => grant({ requestedScopes: ["*"] }), { code: "CONSENT_SCOPE_NOT_SUPPORTED" });
  assert.throws(() => grant({ requestedScopes: ["admin"], providerScopes: ["admin"] }), { code: "CONSENT_SCOPE_NOT_SUPPORTED" });
  assert.throws(() => grant({ requestedScopes: ["deploy"], providerScopes: ["read"] }), { code: "PROVIDER_SCOPE_EXCEEDS_GRANT" });
  assert.throws(() => grant({ actorUserId: 8 }), { code: "CONSENT_OWNER_REQUIRED" });
  assert.throws(() => grant({ resourceId: "*" }), { code: "CONSENT_RESOURCE_REQUIRED" });
});

test("grant cannot outlive 30 days", () => {
  assert.throws(() => grant({ expiresAt: new Date(NOW + 31 * 86400000).toISOString() }), { code: "CONSENT_EXPIRY_INVALID" });
});

test("revocation is owner-only and immediately denies further actions", () => {
  const g = grant();
  assert.throws(() => revokeConsentGrant(g, { actorUserId: 8, now: NOW }), { code: "CONSENT_OWNER_REQUIRED" });
  const revoked = revokeConsentGrant(g, { actorUserId: 7, now: NOW });
  assert.equal(revoked.status, "revoked");
  assert.equal(evaluateConsentAction(input(revoked)).code, "ACTIVE_CONSENT_GRANT_REQUIRED");
});

test("grant cannot be replayed against another account or resource", () => {
  const g = grant();
  assert.equal(evaluateConsentAction(input(g, { connectedAccountId: "other" })).code, "CONSENT_RESOURCE_MISMATCH");
  assert.equal(evaluateConsentAction(input(g, { resourceId: "owner/other" })).code, "CONSENT_RESOURCE_MISMATCH");
});

test("security testing requires verified ownership and a fresh one-action owner approval", () => {
  const g = grant();
  assert.equal(evaluateConsentAction(input(g, {
    action: "security_test", resourceOwnershipVerified: false
  })).code, "VERIFIED_RESOURCE_OWNERSHIP_REQUIRED");
  assert.equal(evaluateConsentAction(input(g, { action: "security_test" })).code, "FRESH_OWNER_APPROVAL_REQUIRED");
  const approvedAt = new Date(NOW - 2000).toISOString();
  const approval = {
    approved: true, approverUserId: 7, grantId: g.grantId,
    action: "security_test", resourceId: g.resourceId,
    approvedAt, consumedAt: new Date(NOW - 1000).toISOString(),
    expiresAt: new Date(NOW + 60_000).toISOString()
  };
  const decision = evaluateConsentAction(input(g, {
    action: "security_test", approval
  }));
  assert.equal(decision.allowed, true, JSON.stringify(decision));
});

test("high-impact actions require a fresh one-action owner approval", () => {
  const g = grant();
  assert.equal(evaluateConsentAction(input(g, { action: "deploy" })).code, "FRESH_OWNER_APPROVAL_REQUIRED");
  const approval = {
    approved: true, approverUserId: 7, grantId: g.grantId,
    action: "deploy", resourceId: g.resourceId,
    approvedAt: new Date(NOW - 2000).toISOString(),
    consumedAt: new Date(NOW - 1000).toISOString(),
    expiresAt: new Date(NOW + 60_000).toISOString()
  };
  assert.equal(evaluateConsentAction(input(g, { action: "deploy", approval: { ...approval, consumedAt: undefined } })).code, "FRESH_OWNER_APPROVAL_REQUIRED");
  assert.equal(evaluateConsentAction(input(g, { action: "deploy", approval })).allowed, true);
  assert.equal(evaluateConsentAction(input(g, { action: "deploy", approval: { ...approval, approverUserId: 8 } })).code, "FRESH_OWNER_APPROVAL_REQUIRED");
  assert.equal(evaluateConsentAction(input(g, { action: "deploy", approval: { ...approval, approvedAt: new Date(NOW - 6 * 60_000).toISOString() } })).code, "FRESH_OWNER_APPROVAL_REQUIRED");
});

test("provider revocation or missing provider scopes always wins over a user grant", () => {
  const g = grant();
  assert.equal(evaluateConsentAction(input(g, { providerScopes: [] })).code, "PROVIDER_PERMISSION_MISSING");
  assert.equal(evaluateConsentAction(input(g, { now: NOW + 120_000 })).code, "CONSENT_GRANT_EXPIRED");
});
