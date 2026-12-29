"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createOAuthStateClaimer, hashOAuthState } = require("./oauth-state-claim");

test("hashOAuthState rejects malformed state and returns a SHA-256 digest", () => {
  assert.throws(() => hashOAuthState("short"), { code: "OAUTH_STATE_INVALID" });
  const state = "s".repeat(48);
  assert.equal(hashOAuthState(state), crypto.createHash("sha256").update(state).digest("hex"));
});

test("claim atomically consumes a valid unconsumed state and returns only required fields", async () => {
  const state = "opaque-state-" + "x".repeat(40);
  let calls = 0;
  const pool = { async query(sql, params) {
    calls += 1;
    assert.match(sql, /UPDATE oauth_states[\s\S]*consumed_at IS NULL[\s\S]*expires_at > CURRENT_TIMESTAMP[\s\S]*RETURNING/);
    assert.equal(params[0], hashOAuthState(state));
    return { rows: [{ user_id: 7, platform: "youtube", scopes: ["upload"], redirect_uri: "https://example.test/callback" }] };
  } };
  const claimed = await createOAuthStateClaimer({ pool }).claim(state);
  assert.equal(calls, 1);
  assert.equal(claimed.user_id, 7);
  assert.equal(claimed.platform, "youtube");
});

test("claim returns null when another callback already consumed or expired the state", async () => {
  const pool = { async query() { return { rows: [] }; } };
  assert.equal(await createOAuthStateClaimer({ pool }).claim("opaque-state-" + "y".repeat(40)), null);
});

test("claim fails closed when the database query fails", async () => {
  const pool = { async query() { throw new Error("database unavailable"); } };
  await assert.rejects(createOAuthStateClaimer({ pool }).claim("opaque-state-" + "z".repeat(40)), /database unavailable/);
});
