"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createConsentRuntime } = require("./hand-of-god-consent-runtime");

function setup() {
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  return {
    runtime: createConsentRuntime({ ownerId: "owner-1", now: () => new Date(now).toISOString(), maxDurationMs: 86400000 }),
    advance: (ms) => { now += ms; }
  };
}
function request(runtime, overrides = {}) {
  return runtime.requestGrant({
    grantId: "grant-1", requesterId: "owner-1", resource: "github_repo",
    actions: ["read", "update"], scopes: ["selected_project"], targetIds: ["repo-1"],
    expiresAt: "2026-01-01T01:00:00.000Z", ownerApproved: true, approvedBy: "owner-1",
    ...overrides
  });
}

test("requires explicit owner approval and creates narrow grants", () => {
  const { runtime } = setup();
  assert.throws(() => request(runtime, { ownerApproved: false }), /owner approval/);
  const grant = request(runtime);
  assert.equal(grant.state, "active");
  assert.deepEqual(runtime.authorize({ grantId: "grant-1", requesterId: "owner-1", resource: "github_repo", targetId: "repo-1", action: "read" }), {
    allowed: true, grantId: "grant-1", expiresAt: "2026-01-01T01:00:00.000Z"
  });
});

test("denies wrong actor, resource, action and target", () => {
  const { runtime } = setup();
  request(runtime);
  for (const input of [
    { requesterId: "other", resource: "github_repo", targetId: "repo-1", action: "read" },
    { requesterId: "owner-1", resource: "other", targetId: "repo-1", action: "read" },
    { requesterId: "owner-1", resource: "github_repo", targetId: "repo-2", action: "read" },
    { requesterId: "owner-1", resource: "github_repo", targetId: "repo-1", action: "delete" }
  ]) assert.equal(runtime.authorize({ grantId: "grant-1", ...input }).allowed, false);
});

test("revocation immediately denies access and only owner may revoke", () => {
  const { runtime } = setup();
  request(runtime);
  assert.throws(() => runtime.revoke("grant-1", "agent-1", "not owner"), /Only the owner/);
  assert.equal(runtime.revoke("grant-1", "owner-1", "User withdrew consent"), true);
  assert.equal(runtime.authorize({ grantId: "grant-1", requesterId: "owner-1", resource: "github_repo", targetId: "repo-1", action: "read" }).reason, "grant_not_active");
});

test("expires grants and rejects unsafe scope, action and duration", () => {
  const { runtime, advance } = setup();
  request(runtime);
  advance(3600001);
  assert.equal(runtime.authorize({ grantId: "grant-1", requesterId: "owner-1", resource: "github_repo", targetId: "repo-1", action: "read" }).reason, "grant_expired");
  assert.throws(() => request(runtime, { grantId: "bad", actions: ["*"] }), /Unsupported actions/);
  assert.throws(() => request(runtime, { grantId: "long", expiresAt: "2026-02-01T00:00:00.000Z" }), /maximum duration/);
  assert.throws(() => request(runtime, { grantId: "wild", expiresAt: "2026-01-01T02:00:00.000Z", scopes: ["selected_project"], targetIds: ["*"] }), /valid identifier/);
});


test("records expiration when listGrants discovers an expired grant", () => {
  const { runtime, advance } = setup();
  request(runtime);
  advance(3600001);
  assert.equal(runtime.listGrants()[0].state, "expired");
  assert.equal(runtime.getAuditLog().filter(event => event.event === "grant_expired").length, 1);
});


test("audits both allowed and denied authorization decisions", () => {
  const { runtime } = setup();
  request(runtime);
  runtime.authorize({ grantId: "grant-1", requesterId: "owner-1", resource: "github_repo", targetId: "repo-1", action: "read" });
  runtime.authorize({ grantId: "grant-1", requesterId: "other-agent", resource: "github_repo", targetId: "repo-1", action: "read" });
  runtime.authorize({ grantId: "missing", requesterId: "other-agent", resource: "github_repo", targetId: "repo-1", action: "read" });
  const decisions = runtime.getAuditLog().filter(event => event.event.startsWith("authorization_"));
  assert.deepEqual(decisions.map(event => event.event), ["authorization_granted", "authorization_denied", "authorization_denied"]);
});
