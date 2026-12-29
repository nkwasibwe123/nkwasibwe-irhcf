"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { requirePlatformOwner } = require("./platform-owner-access");

function response() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("only a database-verified platform owner may pass the owner guard", () => {
  const allowed = response();
  let nextCalled = false;
  requirePlatformOwner({ user: { id: 7, is_owner: true } }, allowed, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  const denied = response();
  requirePlatformOwner({ user: { id: 8, is_owner: false } }, denied, () => assert.fail("non-owner must not pass"));
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.code, "PLATFORM_OWNER_REQUIRED");
  const missing = response();
  requirePlatformOwner({}, missing, () => assert.fail("missing identity must not pass"));
  assert.equal(missing.statusCode, 403);
});
