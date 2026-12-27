"use strict";

const { ACTION_SCOPE, HIGH_IMPACT_ACTIONS, MAX_APPROVAL_TTL_MS } = require("../core/external-access-consent");

/**
 * PostgreSQL repository for HAND OF GOD external-access consent grants.
 * This repository stores authorization decisions; it does not execute provider actions.
 */
function createExternalAccessGrantRepository(pool) {
  if (!pool || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool with connect() is required.");
  }

  async function withTransaction(work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  function mapRow(row) {
    if (!row) return null;
    return {
      grantId: row.grant_id,
      policyVersion: row.policy_version,
      ownerUserId: Number(row.owner_user_id),
      provider: row.provider,
      connectedAccountId: String(row.connected_account_id),
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      scopes: Array.isArray(row.scopes) ? row.scopes : [],
      createdAt: new Date(row.created_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
      status: row.status
    };
  }

  async function create(grant) {
    if (!grant || !Number.isSafeInteger(Number(grant.ownerUserId)) ||
        !Number.isSafeInteger(Number(grant.connectedAccountId)) ||
        !grant.grantId || !Array.isArray(grant.scopes) || !grant.scopes.length) {
      throw Object.assign(new Error("A validated owner-scoped grant is required."), { code: "INVALID_GRANT" });
    }
    return withTransaction(async client => {
      const account = await client.query(
        `SELECT id, platform, status
           FROM connected_accounts
          WHERE id = $1 AND user_id = $2
          FOR UPDATE`,
        [Number(grant.connectedAccountId), Number(grant.ownerUserId)]
      );
      if (!account.rows[0] || account.rows[0].status !== "active" ||
          String(account.rows[0].platform).toLowerCase() !== String(grant.provider).toLowerCase()) {
        throw Object.assign(new Error("The connected account is not active or is not owned by this user."), { code: "CONNECTED_ACCOUNT_NOT_OWNED" });
      }
      const inserted = await client.query(
        `INSERT INTO external_access_grants
          (grant_id, owner_user_id, connected_account_id, provider, resource_type,
           resource_id, scopes, policy_version, status, created_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,'active',$9,$10)
         RETURNING *`,
        [
          grant.grantId, Number(grant.ownerUserId), Number(grant.connectedAccountId),
          grant.provider, grant.resourceType, grant.resourceId,
          JSON.stringify(grant.scopes), grant.policyVersion,
          grant.createdAt, grant.expiresAt
        ]
      );
      await client.query(
        `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
         VALUES ($1, 'external_access_grant_created', $2, $3, 'success', 'high', $4::jsonb)`,
        [Number(grant.ownerUserId), grant.provider, grant.resourceId, JSON.stringify({
          grantId: grant.grantId, connectedAccountId: Number(grant.connectedAccountId),
          resourceType: grant.resourceType, scopes: grant.scopes, expiresAt: grant.expiresAt,
          policyVersion: grant.policyVersion
        })]
      );
      return mapRow(inserted.rows[0]);
    });
  }

  async function get(grantId, ownerUserId) {
    const result = await pool.query(
      `SELECT * FROM external_access_grants
        WHERE grant_id = $1 AND owner_user_id = $2`,
      [String(grantId), Number(ownerUserId)]
    );
    return mapRow(result.rows[0]);
  }

  async function list(ownerUserId, { limit = 50, includeRevoked = true } = {}) {
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 50));
    const result = await pool.query(
      `SELECT * FROM external_access_grants
        WHERE owner_user_id = $1
          AND ($2::boolean OR status = 'active')
        ORDER BY created_at DESC
        LIMIT $3`,
      [Number(ownerUserId), Boolean(includeRevoked), safeLimit]
    );
    return result.rows.map(mapRow);
  }

  async function revoke(grantId, ownerUserId) {
    return withTransaction(async client => {
      const result = await client.query(
        `UPDATE external_access_grants
            SET status = 'revoked', revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP)
          WHERE grant_id = $1 AND owner_user_id = $2 AND status = 'active'
          RETURNING *`,
        [String(grantId), Number(ownerUserId)]
      );
      if (!result.rows[0]) {
        const existing = await client.query(
          `SELECT * FROM external_access_grants WHERE grant_id = $1 AND owner_user_id = $2 FOR UPDATE`,
          [String(grantId), Number(ownerUserId)]
        );
        if (!existing.rows[0]) return null;
        return mapRow(existing.rows[0]);
      }
      const row = result.rows[0];
      await client.query(
        `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
         VALUES ($1, 'external_access_grant_revoked', $2, $3, 'success', 'high', $4::jsonb)`,
        [Number(ownerUserId), row.provider, row.resource_id, JSON.stringify({ grantId: row.grant_id })]
      );
      return mapRow(row);
    });
  }

  async function issueApproval({ approvalId, grantId, ownerUserId, action, resourceId, approvedAt, expiresAt } = {}) {
    const approvedAtMs = Date.parse(approvedAt);
    const expiresAtMs = Date.parse(expiresAt);
    const normalizedAction = String(action || "").trim().toLowerCase();
    if (!approvalId || !grantId || !Number.isSafeInteger(Number(ownerUserId)) ||
        !resourceId || !Number.isFinite(approvedAtMs) || !Number.isFinite(expiresAtMs) ||
        approvedAtMs > Date.now() || expiresAtMs <= approvedAtMs ||
        expiresAtMs <= Date.now() ||
        expiresAtMs > approvedAtMs + MAX_APPROVAL_TTL_MS ||
        !HIGH_IMPACT_ACTIONS.has(normalizedAction) || !ACTION_SCOPE[normalizedAction]) {
      throw Object.assign(new Error("A valid single-action owner approval is required."), { code: "INVALID_OWNER_APPROVAL" });
    }
    return withTransaction(async client => {
      const selected = await client.query(
        `SELECT grant_id, provider, resource_id, status, expires_at, scopes
           FROM external_access_grants
          WHERE grant_id = $1 AND owner_user_id = $2
          FOR UPDATE`,
        [String(grantId), Number(ownerUserId)]
      );
      const grant = selected.rows[0];
      const requiredScope = ACTION_SCOPE[normalizedAction];
      if (!grant || grant.status !== "active" ||
          new Date(grant.expires_at).getTime() <= Date.now() ||
          String(grant.resource_id) !== String(resourceId) ||
          !requiredScope || !HIGH_IMPACT_ACTIONS.has(normalizedAction) ||
          !Array.isArray(grant.scopes) || !grant.scopes.includes(requiredScope)) {
        throw Object.assign(new Error("An active owner grant for this exact resource is required."), { code: "ACTIVE_GRANT_REQUIRED" });
      }
      const inserted = await client.query(
        `INSERT INTO external_access_approvals
          (approval_id, grant_id, owner_user_id, action, resource_id, approved_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING *`,
        [String(approvalId), String(grantId), Number(ownerUserId), normalizedAction, String(resourceId), approvedAt, expiresAt]
      );
      await client.query(
        `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
         VALUES ($1, 'external_access_action_approved', $2, $3, 'success', 'high', $4::jsonb)`,
        [Number(ownerUserId), grant.provider, resourceId, JSON.stringify({
          approvalId, grantId, action: normalizedAction, expiresAt, singleUse: true
        })]
      );
      return {
        approvalId: inserted.rows[0].approval_id,
        grantId: inserted.rows[0].grant_id,
        ownerUserId: Number(inserted.rows[0].owner_user_id),
        action: inserted.rows[0].action,
        resourceId: inserted.rows[0].resource_id,
        approvedAt: new Date(inserted.rows[0].approved_at).toISOString(),
        expiresAt: new Date(inserted.rows[0].expires_at).toISOString(),
        consumedAt: null
      };
    });
  }

  async function consumeApproval({ approvalId, grantId, ownerUserId, action, resourceId } = {}) {
    return withTransaction(async client => {
      const selected = await client.query(
        `SELECT a.*, g.provider
           FROM external_access_approvals a
           JOIN external_access_grants g ON g.grant_id = a.grant_id
           JOIN connected_accounts ca ON ca.id = g.connected_account_id
          WHERE a.approval_id = $1 AND a.grant_id = $2 AND a.owner_user_id = $3
            AND a.action = $4 AND a.resource_id = $5
            AND a.consumed_at IS NULL AND a.expires_at > CURRENT_TIMESTAMP
            AND g.status = 'active' AND g.expires_at > CURRENT_TIMESTAMP
            AND ca.status = 'active' AND ca.user_id = a.owner_user_id
          FOR UPDATE OF a, g, ca`,
        [String(approvalId), String(grantId), Number(ownerUserId), String(action), String(resourceId)]
      );
      const approval = selected.rows[0];
      if (!approval) return null;
      const consumed = await client.query(
        `UPDATE external_access_approvals
            SET consumed_at = CURRENT_TIMESTAMP
          WHERE approval_id = $1 AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP
          RETURNING consumed_at`,
        [String(approvalId)]
      );
      if (!consumed.rows[0]) return null;
      await client.query(
        `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
         VALUES ($1, 'external_access_approval_consumed', $2, $3, 'success', 'high', $4::jsonb)`,
        [Number(ownerUserId), approval.provider, resourceId, JSON.stringify({
          approvalId, grantId, action, singleUse: true
        })]
      );
      return {
        approved: true,
        approvalId: approval.approval_id,
        approverUserId: Number(approval.owner_user_id),
        grantId: approval.grant_id,
        action: approval.action,
        resourceId: approval.resource_id,
        approvedAt: new Date(approval.approved_at).toISOString(),
        expiresAt: new Date(approval.expires_at).toISOString(),
        consumedAt: new Date(consumed.rows[0].consumed_at).toISOString()
      };
    });
  }

  async function claimActionRequest({ ownerUserId, grantId, idempotencyKey, action, resourceId } = {}) {
    const normalizedAction = String(action || "").trim().toLowerCase();
    const key = String(idempotencyKey || "").trim();
    if (!Number.isSafeInteger(Number(ownerUserId)) || !grantId ||
        !/^[A-Za-z0-9._:-]{12,160}$/.test(key) ||
        !HIGH_IMPACT_ACTIONS.has(normalizedAction) || !ACTION_SCOPE[normalizedAction] || !resourceId) {
      throw Object.assign(new Error("Invalid high-impact action request identity."), { code: "INVALID_ACTION_REQUEST" });
    }
    return withTransaction(async client => {
      const selected = await client.query(
        `SELECT scopes, status, resource_id, expires_at
           FROM external_access_grants
          WHERE grant_id = $1 AND owner_user_id = $2
          FOR UPDATE`,
        [String(grantId), Number(ownerUserId)]
      );
      const grant = selected.rows[0];
      if (!grant || grant.status !== "active" ||
          new Date(grant.expires_at).getTime() <= Date.now() ||
          String(grant.resource_id) !== String(resourceId) ||
          !Array.isArray(grant.scopes) || !grant.scopes.includes(ACTION_SCOPE[normalizedAction])) {
        throw Object.assign(new Error("An active grant for this exact high-impact action is required."), { code: "ACTIVE_GRANT_REQUIRED" });
      }
      const inserted = await client.query(
        `INSERT INTO external_access_action_requests
          (owner_user_id, grant_id, idempotency_key, action, resource_id, status)
         VALUES ($1,$2,$3,$4,$5,'pending')
         ON CONFLICT (owner_user_id, grant_id, idempotency_key) DO NOTHING
         RETURNING request_id`,
        [Number(ownerUserId), String(grantId), key, normalizedAction, String(resourceId)]
      );
      if (!inserted.rows[0]) return { claimed: false, requestId: null };
      return { claimed: true, requestId: Number(inserted.rows[0].request_id) };
    });
  }

  async function finishActionRequest({ requestId, ownerUserId, status } = {}) {
    if (!Number.isSafeInteger(Number(requestId)) || !Number.isSafeInteger(Number(ownerUserId)) ||
        !["succeeded", "failed"].includes(status)) {
      throw Object.assign(new Error("Invalid action request completion."), { code: "INVALID_ACTION_REQUEST_COMPLETION" });
    }
    const result = await pool.query(
      `UPDATE external_access_action_requests
          SET status = $1, updated_at = CURRENT_TIMESTAMP
        WHERE request_id = $2 AND owner_user_id = $3 AND status = 'pending'
        RETURNING request_id, status`,
      [status, Number(requestId), Number(ownerUserId)]
    );
    return result.rows[0] || null;
  }

  async function recordActionEvent({ ownerUserId, provider, resourceId, action, status = "authorized", metadata = {} } = {}) {
    if (!Number.isSafeInteger(Number(ownerUserId)) || !provider || !resourceId || !action ||
        !["authorized", "success", "failure", "denied"].includes(status)) {
      throw Object.assign(new Error("Invalid external action audit event."), { code: "INVALID_EXTERNAL_ACTION_AUDIT" });
    }
    await pool.query(
      `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        Number(ownerUserId),
        "external_access_action_" + String(action).slice(0, 60),
        String(provider).slice(0, 60),
        String(resourceId).slice(0, 180),
        status,
        HIGH_IMPACT_ACTIONS.has(String(action).toLowerCase()) ? "high" : "low",
        JSON.stringify({ ...metadata, recordedAt: new Date().toISOString() })
      ]
    );
    return true;
  }

  return Object.freeze({ create, get, list, revoke, issueApproval, consumeApproval, claimActionRequest, finishActionRequest, recordActionEvent });
}

module.exports = { createExternalAccessGrantRepository };
