"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createExternalAccessGrantRepository } = require("./external-access-grant-repository");

const row = {
  grant_id: "grant-1", owner_user_id: 9, connected_account_id: 12,
  provider: "github", resource_type: "repository", resource_id: "org/repo",
  scopes: ["read"], policy_version: "1.0.0", status: "active",
  created_at: "2026-12-27T10:00:00.000Z", expires_at: "2026-12-28T10:00:00.000Z",
  revoked_at: null
};
function mockPool(handler) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql: String(sql).trim(), params });
      return handler(String(sql).trim(), params, calls);
    },
    release() { calls.push({ sql: "RELEASE", params: [] }); }
  };
  return { calls, pool: {
    async connect() { return client; },
    async query(sql, params = []) { calls.push({ sql: String(sql).trim(), params }); return handler(String(sql).trim(), params, calls); }
  }};
}

test("repository requires a PostgreSQL pool", () => {
  assert.throws(() => createExternalAccessGrantRepository({}), /connect/);
});

test("create binds owner, connected account and resource in parameterized SQL and audits", async () => {
  const { pool, calls } = mockPool((sql) => {
    if (sql.startsWith("SELECT id, platform")) return { rows: [{ id: 12, platform: "github", status: "active" }] };
    if (sql.startsWith("INSERT INTO external_access_grants")) return { rows: [row] };
    return { rows: [] };
  });
  const repository = createExternalAccessGrantRepository(pool);
  const result = await repository.create({
    grantId: "grant-1", ownerUserId: 9, connectedAccountId: "12",
    provider: "github", resourceType: "repository", resourceId: "org/repo",
    scopes: ["read"], policyVersion: "1.0.0",
    createdAt: row.created_at, expiresAt: row.expires_at
  });
  assert.equal(result.grantId, "grant-1");
  assert.ok(calls.some(c => c.sql.startsWith("INSERT INTO audit_events")));
  assert.ok(calls.some(c => c.sql === "COMMIT"));
  assert.ok(calls.every(c => !c.sql.includes("org/repo")));
});

test("create rolls back when connected account is not owned and active", async () => {
  const { pool, calls } = mockPool(sql => {
    if (sql.startsWith("SELECT id, platform")) return { rows: [] };
    return { rows: [] };
  });
  const repository = createExternalAccessGrantRepository(pool);
  await assert.rejects(() => repository.create({
    grantId: "grant-1", ownerUserId: 9, connectedAccountId: "12",
    provider: "github", resourceType: "repository", resourceId: "org/repo",
    scopes: ["read"], policyVersion: "1.0.0",
    createdAt: row.created_at, expiresAt: row.expires_at
  }), { code: "CONNECTED_ACCOUNT_NOT_OWNED" });
  assert.ok(calls.some(c => c.sql === "ROLLBACK"));
  assert.ok(!calls.some(c => c.sql.startsWith("INSERT INTO external_access_grants")));
});

test("get and list are owner-scoped and list caps results", async () => {
  const { pool, calls } = mockPool(sql => ({ rows: sql.startsWith("SELECT *") ? [row] : [] }));
  const repository = createExternalAccessGrantRepository(pool);
  assert.equal((await repository.get("grant-1", 9)).ownerUserId, 9);
  assert.equal((await repository.list(9, { limit: 999 })).length, 1);
  assert.deepEqual(calls[0].params, ["grant-1", 9]);
  assert.equal(calls[1].params[2], 100);
});

test("revoke writes durable status and audit record only for the owner", async () => {
  const revoked = { ...row, status: "revoked", revoked_at: "2026-12-27T11:00:00.000Z" };
  const { pool, calls } = mockPool(sql => {
    if (sql.startsWith("UPDATE external_access_grants")) return { rows: [revoked] };
    return { rows: [] };
  });
  const repository = createExternalAccessGrantRepository(pool);
  const result = await repository.revoke("grant-1", 9);
  assert.equal(result.status, "revoked");
  assert.ok(calls.some(c => c.sql.startsWith("INSERT INTO audit_events")));
  assert.ok(calls.some(c => c.sql === "COMMIT"));
});

test("revoke returns null when grant is not owned by the caller", async () => {
  const { pool } = mockPool(() => ({ rows: [] }));
  const repository = createExternalAccessGrantRepository(pool);
  assert.equal(await repository.revoke("grant-1", 10), null);
});
