"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createNativeKeyring } = require("./native-keyring");
const { createNativeSessionService } = require("./native-identity-session");

function fixture() {
  const calls = [];
  const rows = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("INSERT INTO irhcf_native_sessions")) {
        rows.push({ id: params[0], userId: params[1], tokenHash: params[2], tokenVersion: params[3], expiresAt: params[4] });
        return { rows: [] };
      }
      if (sql.includes("SELECT s.id")) {
        const row = rows.find(item => item.tokenHash === params[0] && !item.revoked);
        return { rows: row ? [{ id: row.id, user_id: row.userId, token_version: row.tokenVersion, current_token_version: row.tokenVersion, name: "Test User", email: "test@example.com" }] : [] };
      }
      if (sql.includes("UPDATE irhcf_native_sessions SET last_seen_at")) return { rows: [] };
      if (sql.includes("UPDATE irhcf_native_sessions SET revoked_at") && sql.includes("token_hash")) {
        const row = rows.find(item => item.tokenHash === params[0] && !item.revoked);
        if (row) row.revoked = true;
        return { rows: row ? [{ id: row.id }] : [] };
      }
      if (sql.includes("UPDATE irhcf_native_sessions SET revoked_at") && sql.includes("user_id")) {
        const active = rows.filter(item => item.userId === params[0] && !item.revoked);
        active.forEach(item => { item.revoked = true; });
        return { rows: active.map(item => ({ id: item.id })) };
      }
      return { rows: [] };
    }
  };
  const keyring = createNativeKeyring({ rootSecret: "test-root-secret-that-is-at-least-32-bytes-long" });
  return { service: createNativeSessionService({ pool, keyring }), calls, rows };
}

test("issues opaque high-entropy session tokens and stores only keyed digests", async () => {
  const { service, calls } = fixture();
  const issued = await service.issue({ userId: 7, tokenVersion: 2 });
  assert.equal(Buffer.from(issued.token, "base64url").length, 32);
  assert.equal(calls[0].params[2].length, 64);
  assert.notEqual(calls[0].params[2], issued.token);
  assert.equal(calls[0].params[3], 2);
});

test("verifies a session and returns a minimal user identity", async () => {
  const { service } = fixture();
  const issued = await service.issue({ userId: 7 });
  const result = await service.verify(issued.token);
  assert.equal(result.user.id, 7);
  assert.equal(result.user.email, "test@example.com");
  assert.equal(Object.hasOwn(result.user, "password_hash"), false);
});

test("rejects malformed tokens without querying the database", async () => {
  const { service, calls } = fixture();
  assert.equal(await service.verify("bad-token"), null);
  assert.equal(calls.length, 0);
});

test("revokes a session and rejects it afterwards", async () => {
  const { service } = fixture();
  const issued = await service.issue({ userId: 7 });
  assert.equal(await service.revoke(issued.token), true);
  assert.equal(await service.verify(issued.token), null);
});

test("revokes every active session belonging to one user", async () => {
  const { service } = fixture();
  const first = await service.issue({ userId: 7 });
  const second = await service.issue({ userId: 7 });
  await service.issue({ userId: 8 });
  assert.equal(await service.revokeAll(7), 2);
  assert.equal(await service.verify(first.token), null);
  assert.equal(await service.verify(second.token), null);
});

test("rejects invalid user IDs and unsafe lifetimes", async () => {
  const { service } = fixture();
  await assert.rejects(() => service.issue({ userId: 0 }), /userId/);
  await assert.rejects(() => service.issue({ userId: 1, ttlSeconds: 1 }), /lifetime/);
  await assert.rejects(() => service.issue({ userId: 1, ttlSeconds: 60 * 60 * 24 * 91 }), /lifetime/);
  await assert.rejects(() => service.revokeAll(-1), /userId/);
});
