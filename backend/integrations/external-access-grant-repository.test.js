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

test("issueApproval persists only a scoped high-impact approval with a five-minute limit", async () => {
  const approvalRow = {
    approval_id: "approval-1", grant_id: "grant-1", owner_user_id: 9,
    action: "deploy", resource_id: "org/repo",
    approved_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 240000).toISOString(),
    consumed_at: null
  };
  const { pool, calls } = mockPool(sql => {
    if (sql.startsWith("SELECT grant_id, provider")) return { rows: [{ ...row, scopes: ["deploy"] }] };
    if (sql.startsWith("INSERT INTO external_access_approvals")) return { rows: [approvalRow] };
    return { rows: [] };
  });
  const repository = createExternalAccessGrantRepository(pool);
  const approval = await repository.issueApproval({
    approvalId: "approval-1", grantId: "grant-1", ownerUserId: 9,
    action: "deploy", resourceId: "org/repo",
    approvedAt: approvalRow.approved_at, expiresAt: approvalRow.expires_at
  });
  assert.equal(approval.action, "deploy");
  assert.ok(calls.some(c => c.sql.startsWith("INSERT INTO audit_events")));
  await assert.rejects(() => repository.issueApproval({
    approvalId: "approval-2", grantId: "grant-1", ownerUserId: 9,
    action: "deploy", resourceId: "org/repo",
    approvedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString()
  }), { code: "INVALID_OWNER_APPROVAL" });
});

test("issueApproval rejects an approval whose expiry is already past", async () => {
  const { pool } = mockPool(() => ({ rows: [{ ...row, scopes: ["deploy"] }] }));
  const repository = createExternalAccessGrantRepository(pool);
  const approvedAt = new Date(Date.now() - 600000).toISOString();
  const expiresAt = new Date(Date.now() - 300000).toISOString();
  await assert.rejects(() => repository.issueApproval({
    approvalId: "approval-expired", grantId: "grant-1", ownerUserId: 9,
    action: "deploy", resourceId: "org/repo", approvedAt, expiresAt
  }), { code: "INVALID_OWNER_APPROVAL" });
});

test("consumeApproval atomically consumes one valid approval and writes an audit event", async () => {
  const approvalRow = {
    ...row, approval_id: "approval-1", grant_id: "grant-1",
    owner_user_id: 9, action: "deploy", resource_id: "org/repo",
    approved_at: new Date(Date.now() - 60000).toISOString(),
    expires_at: new Date(Date.now() + 240000).toISOString(),
    provider: "github"
  };
  let consumedAlready = false;
  const { pool, calls } = mockPool(sql => {
    if (sql.startsWith("SELECT a.*")) return { rows: consumedAlready ? [] : [approvalRow] };
    if (sql.startsWith("UPDATE external_access_approvals")) {
      consumedAlready = true;
      return { rows: [{ consumed_at: new Date().toISOString() }] };
    }
    return { rows: [] };
  });
  const repository = createExternalAccessGrantRepository(pool);
  const approval = await repository.consumeApproval({
    approvalId: "approval-1", grantId: "grant-1", ownerUserId: 9,
    action: "deploy", resourceId: "org/repo"
  });
  assert.equal(approval.approved, true);
  assert.equal(approval.approvalId, "approval-1");
  assert.ok(Date.parse(approval.consumedAt) > Date.parse(approval.approvedAt));
  assert.ok(calls.some(c => c.sql.startsWith("UPDATE external_access_approvals")));
  assert.ok(calls.some(c => c.sql.startsWith("INSERT INTO audit_events")));
  assert.equal(await repository.consumeApproval({
    approvalId: "approval-1", grantId: "grant-1", ownerUserId: 9,
    action: "deploy", resourceId: "org/repo"
  }), null);
});

test("consumeApproval returns null when the approval is missing or already consumed", async () => {
  const { pool } = mockPool(() => ({ rows: [] }));
  const repository = createExternalAccessGrantRepository(pool);
  assert.equal(await repository.consumeApproval({
    approvalId: "missing", grantId: "grant-1", ownerUserId: 9,
    action: "deploy", resourceId: "org/repo"
  }), null);
});

test("claimActionRequest reserves a single idempotency key for an active scoped grant", async () => {
  const claimed = new Set();
  const { pool, calls } = mockPool(sql => {
    if (sql.startsWith("SELECT scopes, status")) return { rows: [{
      scopes: ["deploy"], status: "active", resource_id: "org/repo",
      expires_at: new Date(Date.now() + 60000).toISOString()
    }] };
    if (sql.startsWith("INSERT INTO external_access_action_requests")) {
      const key = calls.find(call => call.sql === sql)?.params?.[2];
      if (claimed.has(key)) return { rows: [] };
      claimed.add(key);
      return { rows: [{ request_id: 41 }] };
    }
    if (sql.startsWith("UPDATE external_access_action_requests")) return { rows: [{ request_id: 41, status: "succeeded" }] };
    return { rows: [] };
  });
  const repository = createExternalAccessGrantRepository(pool);
  const args = {
    ownerUserId: 9, grantId: "grant-1", idempotencyKey: "deploy-request-0001",
    action: "deploy", resourceId: "org/repo"
  };
  assert.deepEqual(await repository.claimActionRequest(args), { claimed: true, requestId: 41 });
  assert.deepEqual(await repository.claimActionRequest(args), { claimed: false, requestId: null });
  assert.equal((await repository.finishActionRequest({
    requestId: 41, ownerUserId: 9, status: "succeeded"
  })).status, "succeeded");
});

test("claimActionRequest refuses expired, revoked or out-of-scope grants", async () => {
  const { pool } = mockPool(() => ({ rows: [{
    scopes: ["read"], status: "revoked", resource_id: "other/repo",
    expires_at: new Date(Date.now() - 1000).toISOString()
  }] }));
  const repository = createExternalAccessGrantRepository(pool);
  await assert.rejects(() => repository.claimActionRequest({
    ownerUserId: 9, grantId: "grant-1", idempotencyKey: "deploy-request-0002",
    action: "deploy", resourceId: "org/repo"
  }), { code: "ACTIVE_GRANT_REQUIRED" });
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
