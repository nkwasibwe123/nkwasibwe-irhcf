"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createApproval, authorizeOperation, assessSecuritySignals } = require("./authorized-control-plane");

const base = { userId: "owner-1", assetId: "render-service-1", actions: ["read_status", "restart_service"], approvedAt: 1000, expiresAt: 2000 };
const approved = createApproval(base);

test("allows only enrolled asset and explicitly approved action", () => {
  assert.equal(authorizeOperation({ approval: approved, userId: "owner-1", assetId: "render-service-1", action: "restart_service", now: 1500, enrolled: true, ownerAuthenticated: true }).allowed, true);
});
test("denies missing owner authentication and unenrolled assets", () => {
  assert.equal(authorizeOperation({ approval: approved, userId: "owner-1", assetId: "render-service-1", action: "read_status", now: 1500, enrolled: true }).code, "AUTHENTICATION_REQUIRED");
  assert.equal(authorizeOperation({ approval: approved, userId: "owner-1", assetId: "render-service-1", action: "read_status", now: 1500, ownerAuthenticated: true }).code, "ASSET_NOT_ENROLLED");
});
test("denies approval scope mismatch, unapproved actions, and expired approvals", () => {
  const common = { approval: approved, userId: "owner-1", assetId: "render-service-1", enrolled: true, ownerAuthenticated: true };
  assert.equal(authorizeOperation({ ...common, assetId: "other", action: "read_status", now: 1500 }).code, "APPROVAL_SCOPE_MISMATCH");
  assert.equal(authorizeOperation({ ...common, action: "deploy_approved_release", now: 1500 }).code, "ACTION_NOT_APPROVED");
  assert.equal(authorizeOperation({ ...common, action: "read_status", now: 2000 }).code, "APPROVAL_EXPIRED");
});
test("refuses bypass, credential theft, and disabling security controls", () => {
  assert.throws(() => createApproval({ ...base, actions: ["bypass_authentication"] }), /prohibited action/);
  assert.equal(authorizeOperation({ approval: approved, userId: "owner-1", assetId: "render-service-1", action: "disable_security", now: 1500, enrolled: true, ownerAuthenticated: true }).code, "PROHIBITED_ACTION");
});
test("requires approval expiry within the bounded window", () => {
  assert.throws(() => createApproval({ ...base, expiresAt: 1000 + 16 * 60 * 1000 }), /15 minutes/);
});
test("detects defensive signals and returns protective actions only", () => {
  const result = assessSecuritySignals([
    ...Array.from({ length: 5 }, () => ({ type: "failed_logins" })),
    { type: "malware_indicator" }
  ]);
  assert.equal(result.detected, true);
  assert.equal(result.findings.length, 2);
  assert.equal(result.policy, "defensive_only_no_counter_intrusion");
});
test("ignores unknown security signal names", () => {
  assert.equal(assessSecuritySignals([{ type: "unknown" }]).detected, false);
});
