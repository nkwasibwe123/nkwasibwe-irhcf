"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { SAFE_ACTIONS, evaluateControlRequest } = require("./autonomy-control-policy");
const base = { actorId: "owner-1", resource: "workspace:project-7", action: SAFE_ACTIONS.LOCAL_READ, adapterAvailable: true };

test("unknown, unapproved and bypass actions fail closed", () => {
  assert.equal(evaluateControlRequest({ ...base, action: "unknown" }).code, "ACTION_NOT_ALLOWLISTED");
  assert.equal(evaluateControlRequest({ ...base, action: "credential_bypass" }).code, "PROHIBITED_ACTION");
  assert.equal(evaluateControlRequest(base, { emergencyStop: true }).code, "EMERGENCY_STOP_ACTIVE");
});
test("control requests require authenticated actor, resource and adapter", () => {
  assert.equal(evaluateControlRequest({ ...base, actorId: "" }).code, "REQUEST_CONTEXT_REQUIRED");
  assert.equal(evaluateControlRequest({ ...base, adapterAvailable: false }).code, "ADAPTER_UNAVAILABLE");
});
test("least privilege rejects scopes not granted by resource owner", () => {
  const result = evaluateControlRequest({ ...base, action: SAFE_ACTIONS.AUTHORIZED_READ, ownerAuthorization: { status: "approved", resource: base.resource, approvedBy: base.actorId, ownerId: "owner-1", expiresAt: new Date(Date.now() + 60000).toISOString() },
    requestedScopes: ["files:read", "files:write"], grantedScopes: ["files:read"] });
  assert.equal(result.code, "SCOPE_NOT_GRANTED");
});
test("external reads and camera streams require explicit owner authorization", () => {
  assert.equal(evaluateControlRequest({ ...base, action: SAFE_ACTIONS.AUTHORIZED_READ,
    requestedScopes: ["files:read"], grantedScopes: ["files:read"] }).code, "OWNER_AUTHORIZATION_REQUIRED");
  assert.equal(evaluateControlRequest({ ...base, action: SAFE_ACTIONS.AUTHORIZED_CAMERA_READ, ownerAuthorization: { status: "approved", resource: base.resource, approvedBy: base.actorId, ownerId: "owner-1", expiresAt: new Date(Date.now() + 60000).toISOString() },
    requestedScopes: ["camera:read"], grantedScopes: ["camera:read"] }).allowed, true);
});
test("public satellite imagery requires verified source licensing", () => {
  const request = { ...base, action: SAFE_ACTIONS.PUBLIC_SATELLITE_READ,
    requestedScopes: ["public:geospatial"], grantedScopes: ["public:geospatial"] };
  assert.equal(evaluateControlRequest(request).code, "DATA_LICENSE_NOT_VERIFIED");
  assert.equal(evaluateControlRequest({ ...request, dataLicenseVerified: true }).allowed, true);
});
test("writes and candidate builds need a fresh approval tied to exact action and resource", () => {
  const now = 1800000000000;
  const request = { ...base, action: SAFE_ACTIONS.AUTHORIZED_WRITE, ownerAuthorization: { status: "approved", resource: base.resource, approvedBy: base.actorId, ownerId: "owner-1", expiresAt: new Date(now + 60000).toISOString() },
    requestedScopes: ["files:write"], grantedScopes: ["files:write"],
    approval: { status: "approved", action: SAFE_ACTIONS.AUTHORIZED_WRITE, resource: base.resource,
      approvedBy: base.actorId, scopes: ["files:write"], expiresAt: new Date(now + 60000).toISOString() } };
  assert.equal(evaluateControlRequest(request, { now }).allowed, true);
  assert.equal(evaluateControlRequest({ ...request, approval: { ...request.approval, resource: "workspace:other" } }, { now }).code, "EXACT_ACTION_APPROVAL_REQUIRED");
  assert.equal(evaluateControlRequest({ ...request, approval: { ...request.approval, expiresAt: new Date(now - 1).toISOString() } }, { now }).code, "EXACT_ACTION_APPROVAL_REQUIRED");
});
test("zero-cost mode blocks billable actions", () => {
  const request = { ...base, estimatedCostRwf: 1, availableBudgetRwf: 100, paidUsageApproved: true };
  assert.equal(evaluateControlRequest(request, { zeroCostMode: true }).code, "COST_POLICY_BLOCKED");
  assert.equal(evaluateControlRequest(request, { zeroCostMode: false }).code, "COST_POLICY_BLOCKED");
  assert.equal(evaluateControlRequest({ ...request, estimatedCostRwf: 0, availableBudgetRwf: 0 }, { zeroCostMode: true }).allowed, true);
  assert.equal(evaluateControlRequest(request, { zeroCostMode: false, paidSpendGuardReady: true }).allowed, true);
});
test("successful decision returns a bounded permission record", () => {
  const result = evaluateControlRequest({ ...base, action: SAFE_ACTIONS.AUTHORIZED_READ, ownerAuthorization: { status: "approved", resource: base.resource, approvedBy: base.actorId, ownerId: "owner-1", expiresAt: new Date(Date.now() + 60000).toISOString() },
    requestedScopes: ["files:read"], grantedScopes: ["files:read"] });
  assert.equal(result.allowed, true);
  assert.match(result.controlId, /^ctl_[a-f0-9]{16}$/);
  assert.deepEqual(result.scopes, ["files:read"]);
  assert.equal(result.policy.noSecurityBypass, true);
});
