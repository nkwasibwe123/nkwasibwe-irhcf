"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createExternalAccessRouter } = require("./external-access-routes");

function makePool() {
  const calls = [];
  const account = {
    id: 12, user_id: 7, platform: "github", status: "active",
    scopes: ["repo"], external_account_id: "acct-1"
  };
  let approvalConsumed = false;
  const claimedActionKeys = new Set();
  const grantRow = {
    grant_id: "grant-1", owner_user_id: 7, connected_account_id: 12,
    provider: "github", resource_type: "repository", resource_id: "org/repo",
    scopes: ["read", "deploy"], policy_version: "1.0.0", status: "active",
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 86400000).toISOString(), revoked_at: null
  };
  const handler = async (sql, params = []) => {
    calls.push({ sql: String(sql).trim(), params });
    if (sql.includes("FROM connected_accounts") && sql.includes("SELECT id, user_id")) return { rows: [account] };
    if (sql.includes("FROM connected_accounts") && sql.includes("SELECT id, platform")) return { rows: [{ id: 12, platform: "github", status: "active" }] };
    if (sql.includes("INSERT INTO external_access_grants")) return { rows: [grantRow] };
    if (sql.includes("UPDATE external_access_grants")) return { rows: [{ ...grantRow, status: "revoked", revoked_at: new Date().toISOString() }] };
    if (sql.includes("SELECT * FROM external_access_grants")) return { rows: [grantRow] };
    if (sql.includes("SELECT grant_id, provider, resource_id")) return { rows: [grantRow] };
    if (sql.includes("SELECT scopes, status, resource_id, expires_at")) return { rows: [{
      scopes: ["read", "deploy"], status: "active", resource_id: "org/repo",
      expires_at: new Date(Date.now() + 86400000).toISOString()
    }] };
    if (sql.includes("INSERT INTO external_access_action_requests")) {
      const key = String(params[2]);
      if (claimedActionKeys.has(key)) return { rows: [] };
      claimedActionKeys.add(key);
      return { rows: [{ request_id: 41 }] };
    }
    if (sql.includes("UPDATE external_access_action_requests")) return { rows: [{ request_id: params[1], status: params[0] }] };
    if (sql.includes("SELECT a.*")) return { rows: approvalConsumed ? [] : [{
      approval_id: "approval-1", grant_id: "grant-1", owner_user_id: 7,
      action: "deploy", resource_id: "org/repo",
      approved_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() + 240000).toISOString(),
      provider: "github"
    }] };
    if (sql.includes("UPDATE external_access_approvals")) {
      approvalConsumed = true;
      return { rows: [{ consumed_at: new Date().toISOString() }] };
    }
    if (sql.includes("INSERT INTO external_access_approvals")) return { rows: [{
      approval_id: "approval-1", grant_id: "grant-1", owner_user_id: 7,
      action: "deploy", resource_id: "org/repo",
      approved_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 300000).toISOString(), consumed_at: null
    }] };
    return { rows: [] };
  };
  return {
    calls,
    pool: {
      query: handler,
      async connect() {
        return { query: handler, release() { calls.push({ sql: "RELEASE", params: [] }); } };
      }
    }
  };
}

async function withApp(providerAdapters, run, { stepUp = true } = {}) {
  const { pool, calls } = makePool();
  const app = express();
  app.use(express.json());
  app.use("/api/external-access", createExternalAccessRouter({
    pool, providerAdapters,
    authenticateToken(req, res, next) { req.user = { id: 7 }; next(); },
    requireStepUpAuth: stepUp ? (req, res, next) => { req.user.stepUpAuthenticated = true; next(); } : undefined
  }));
  const server = await new Promise(resolve => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/external-access`;
    await run(base, calls);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("router requires authentication middleware and a PostgreSQL pool", () => {
  assert.throws(() => createExternalAccessRouter({}), /PostgreSQL pool/);
  assert.throws(() => createExternalAccessRouter({ pool: { query() {}, connect() {} } }), /Authentication middleware/);
});

test("grant creation fails closed when fresh owner re-authentication is not configured", async () => {
  await withApp({}, async base => {
    const response = await fetch(base + "/grants", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        connectedAccountId: 12, resourceType: "repository", resourceId: "org/repo",
        scopes: ["read"], confirmAccess: true
      })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "FRESH_OWNER_AUTHENTICATION_REQUIRED");
  }, { stepUp: false });
});

test("grant request fails closed when provider resource verification is unavailable", async () => {
  await withApp({}, async base => {
    const response = await fetch(base + "/grants", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        connectedAccountId: 12, resourceType: "repository", resourceId: "org/repo",
        scopes: ["read"], confirmAccess: true
      })
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "PROVIDER_RESOURCE_VERIFICATION_UNAVAILABLE");
  });
});

test("grant request persists only after exact provider resource verification and explicit consent", async base => {
  await withApp({
    github: {
      async verifyResourceAccess({ resourceType, resourceId }) {
        return {
          verified: resourceType === "repository" && resourceId === "org/repo",
          providerScopes: ["read"]
        };
      }
    }
  }, async (base, calls) => {
    const response = await fetch(base + "/grants", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        connectedAccountId: 12, resourceType: "repository", resourceId: "org/repo",
        scopes: ["read"], confirmAccess: true
      })
    });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).grant.grantId, "grant-1");
    assert.ok(calls.some(c => c.sql.includes("INSERT INTO external_access_grants")));
    assert.ok(calls.some(c => c.sql.includes("INSERT INTO audit_events")));
  });
});

test("grant request rejects unverified resource and never persists", async () => {
  await withApp({
    github: { async verifyResourceAccess() { return { verified: false, providerScopes: ["read"] }; } }
  }, async (base, calls) => {
    const response = await fetch(base + "/grants", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        connectedAccountId: 12, resourceType: "repository", resourceId: "someone-elses/repo",
        scopes: ["read"], confirmAccess: true
      })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "PROVIDER_RESOURCE_ACCESS_NOT_VERIFIED");
    assert.ok(!calls.some(c => c.sql.includes("INSERT INTO external_access_grants")));
  });
});

test("grant request requires explicit consent and exact resource identity", async () => {
  await withApp({}, async base => {
    const response = await fetch(base + "/grants", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        connectedAccountId: 12, resourceType: "repository", resourceId: "*",
        scopes: ["read"], confirmAccess: false
      })
    });
    assert.equal(response.status, 400);
  });
});

test("high-impact approval fails closed when fresh owner re-authentication is not configured", async () => {
  await withApp({}, async base => {
    const response = await fetch(base + "/grants/grant-1/approvals", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "deploy", confirmAction: true })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "FRESH_OWNER_AUTHENTICATION_REQUIRED");
  }, { stepUp: false });
});

test("high-impact action approval requires explicit owner confirmation and is single-use", async () => {
  await withApp({}, async base => {
    const response = await fetch(base + "/grants/grant-1/approvals", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "deploy", confirmAction: true })
    });
    assert.equal(response.status, 201);
    const payload = await response.json();
    assert.equal(payload.approval.singleUse, true);
    assert.equal(payload.approval.action, "deploy");
    assert.ok(payload.approval.expiresAt);
  });
});

test("high-impact action approval is not issued without explicit confirmation", async () => {
  await withApp({}, async base => {
    const response = await fetch(base + "/grants/grant-1/approvals", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "deploy", confirmAction: false })
    });
    assert.equal(response.status, 400);
  });
});

test("action execution fails closed when no trusted provider action adapter exists", async () => {
  await withApp({}, async (base, calls) => {
    const response = await fetch(base + "/grants/grant-1/actions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "read", payload: {} })
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "PROVIDER_ACTION_ADAPTER_UNAVAILABLE");
  });
});

test("low-impact action executes only after live grant and provider resource verification", async () => {
  let executed = false;
  await withApp({
    github: {
      async verifyResourceAccess({ resourceType, resourceId }) {
        return { verified: resourceType === "repository" && resourceId === "org/repo", providerScopes: ["read", "deploy"] };
      },
      async executeAction({ action, payload, actorUserId }) {
        executed = true;
        assert.equal(action, "read");
        assert.equal(actorUserId, 7);
        assert.deepEqual(payload, { path: "README.md" });
        return { status: "read_complete", accessToken: "must-not-leak", nested: { refreshToken: "also-secret", note: "safe" } };
      }
    }
  }, async base => {
    const response = await fetch(base + "/grants/grant-1/actions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "read", payload: { path: "README.md" } })
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.success, true);
    assert.equal(payload.result.status, "read_complete");
    assert.equal(Object.hasOwn(payload.result, "accessToken"), false);
    assert.equal(Object.hasOwn(payload.result.nested, "refreshToken"), false);
    assert.equal(payload.result.nested.note, "safe");
  });
  assert.equal(executed, true);
});

test("provider scope mismatch does not consume a one-time approval", async () => {
  let approvalConsumed = false;
  let executed = false;
  await withApp({
    github: {
      async verifyResourceAccess() { return { verified: true, providerScopes: ["read"] }; },
      async executeAction() { executed = true; return { ok: true }; }
    }
  }, async (base, calls) => {
    const response = await fetch(base + "/grants/grant-1/actions", {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "deploy-test-000002" },
      body: JSON.stringify({ action: "deploy", approvalId: "approval-1", payload: {} })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "PROVIDER_SCOPE_NOT_AUTHORIZED");
    approvalConsumed = calls.some(call => call.sql.includes("FROM external_access_approvals"));
  });
  assert.equal(approvalConsumed, false);
  assert.equal(executed, false);
});

test("high-impact action executes only after provider verification and one-time owner approval", async () => {
  let executed = 0;
  await withApp({
    github: {
      async verifyResourceAccess({ resourceId }) {
        return { verified: resourceId === "org/repo", providerScopes: ["deploy"] };
      },
      async executeAction({ action, idempotencyKey }) {
        executed += 1;
        assert.equal(action, "deploy");
        assert.equal(idempotencyKey, "deploy-verified-0001");
        return { status: "deployment_queued" };
      }
    }
  }, async base => {
    const approvalResponse = await fetch(base + "/grants/grant-1/approvals", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "deploy", confirmAction: true })
    });
    assert.equal(approvalResponse.status, 201);
    const { approval } = await approvalResponse.json();
    const request = () => fetch(base + "/grants/grant-1/actions", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "deploy-verified-0001" },
      body: JSON.stringify({ action: "deploy", approvalId: approval.approvalId, payload: {} })
    });
    const first = await request();
    assert.equal(first.status, 200);
    assert.equal((await first.json()).result.status, "deployment_queued");
    const replay = await request();
    assert.equal(replay.status, 409);
    assert.equal((await replay.json()).code, "EXTERNAL_ACTION_DUPLICATE_REQUEST");
  });
  assert.equal(executed, 1);
});

test("high-impact action cannot execute without a fresh single-use owner approval", async () => {
  let executed = false;
  await withApp({
    github: {
      async verifyResourceAccess() { return { verified: true, providerScopes: ["deploy"] }; },
      async executeAction() { executed = true; return { status: "deployed" }; }
    }
  }, async base => {
    const response = await fetch(base + "/grants/grant-1/actions", {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "deploy-test-000001" },
      body: JSON.stringify({ action: "deploy", payload: {} })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "FRESH_OWNER_APPROVAL_REQUIRED");
  });
  assert.equal(executed, false);
});

test("owner can revoke a stored grant through the authenticated API", async () => {
  await withApp({}, async base => {
    const response = await fetch(base + "/grants/grant-1", { method: "DELETE" });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.success, true);
    assert.equal(payload.grant.status, "revoked");
  });
});

test("grant listing is scoped to the authenticated owner", async () => {
  await withApp({}, async (base, calls) => {
    const response = await fetch(base + "/grants");
    assert.equal(response.status, 200);
    assert.ok(calls.some(c => c.sql.includes("owner_user_id = $1") && c.params[0] === 7));
  });
});
