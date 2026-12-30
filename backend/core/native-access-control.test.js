"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createAccessControl, normalizePermission } = require("./native-access-control");

const access = createAccessControl();

test("member receives only declared member permissions", () => {
  assert.equal(access.hasPermission({ roles: ["member"], permission: "conversation:write:own" }), true);
  assert.equal(access.hasPermission({ roles: ["member"], permission: "user:delete:any" }), false);
});

test("administrator wildcard grants all valid permissions", () => {
  assert.equal(access.hasPermission({ roles: ["administrator"], permission: "system:inspect:any" }), true);
});

test("explicit deny overrides role and explicit allow grants a scoped permission", () => {
  assert.equal(access.hasPermission({
    roles: ["administrator"],
    permission: "file:read:own",
    subjectId: "u1",
    policy: [{ effect: "deny", permission: "file:read:own", subjectId: "u1" }]
  }), false);
  assert.equal(access.hasPermission({
    roles: ["guest"],
    permission: "billing:read:own",
    subjectId: "u1",
    policy: [{ effect: "allow", permission: "billing:read:own", subjectId: "u1" }]
  }), true);
});

test("policy subject constraints are respected", () => {
  assert.equal(access.hasPermission({
    roles: ["guest"],
    permission: "billing:read:own",
    subjectId: "u2",
    policy: [{ effect: "allow", permission: "billing:read:own", subjectId: "u1" }]
  }), false);
});

test("ownership is explicit and does not grant unrelated permissions", () => {
  assert.equal(access.hasPermission({
    roles: ["member"], permission: "conversation:read:any", subjectId: "u1", resourceOwnerId: "u1"
  }), true);
  assert.equal(access.hasPermission({
    roles: ["member"], permission: "account:delete:any", subjectId: "u1", resourceOwnerId: "u1"
  }), false);
});

test("rejects unknown roles and malformed permissions", () => {
  assert.throws(() => access.hasPermission({ roles: ["root"], permission: "file:read:own" }), /Unknown/);
  assert.throws(() => normalizePermission("file read"), /syntax/);
  assert.throws(() => access.hasPermission({ roles: ["member"], permission: "file:read:own;admin" }), /syntax/);
});

test("describes policy without exposing mutable role arrays", () => {
  const description = access.describe();
  assert.deepEqual(description.roles, ["guest", "member", "moderator", "administrator"]);
  assert.equal(description.policyEffect, "explicit-deny-overrides");
});
