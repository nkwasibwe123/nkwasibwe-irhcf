"use strict";

const crypto = require("node:crypto");
const express = require("express");
const { createConsentGrant, evaluateConsentAction, ACTION_SCOPE, HIGH_IMPACT_ACTIONS, MAX_APPROVAL_TTL_MS } = require("../core/external-access-consent");
const { createExternalAccessGrantRepository } = require("../integrations/external-access-grant-repository");

function sanitizeProviderResult(value, depth = 0) {
  if (depth > 5 || value == null) return value == null ? null : "[omitted]";
  if (typeof value === "string") return value.slice(0, 8000);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map(item => sanitizeProviderResult(item, depth + 1));
  if (typeof value !== "object") return "[omitted]";
  const output = {};
  const blocked = /token|secret|password|authorization|cookie|private.?key|credential|session/i;
  for (const [key, child] of Object.entries(value).slice(0, 60)) {
    if (blocked.test(key)) continue;
    output[String(key).slice(0, 100)] = sanitizeProviderResult(child, depth + 1);
  }
  return output;
}

function createExternalAccessRouter({ pool, authenticateToken, providerAdapters = {}, requireStepUpAuth } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool is required.");
  }
  if (typeof authenticateToken !== "function") {
    throw new TypeError("Authentication middleware is required.");
  }
  const stepUpAuth = typeof requireStepUpAuth === "function"
    ? requireStepUpAuth
    : (req, res) => res.status(403).json({
      success: false, code: "FRESH_OWNER_AUTHENTICATION_REQUIRED",
      error: "Fresh owner re-authentication is not configured; no approval was issued."
    });
  const router = express.Router();
  const repository = createExternalAccessGrantRepository(pool);

  router.get("/grants", authenticateToken, async (req, res) => {
    try {
      const grants = await repository.list(req.user?.id, {
        limit: req.query?.limit,
        includeRevoked: req.query?.includeRevoked !== "false"
      });
      return res.json({ success: true, grants });
    } catch {
      return res.status(500).json({ success: false, code: "EXTERNAL_ACCESS_LIST_FAILED" });
    }
  });

  router.post("/grants", authenticateToken, stepUpAuth, async (req, res) => {
    try {
      const accountId = Number(req.body?.connectedAccountId);
      const resourceType = String(req.body?.resourceType || "").trim().toLowerCase();
      const resourceId = String(req.body?.resourceId || "").trim();
      if (!Number.isSafeInteger(accountId) || accountId < 1 ||
          !/^[a-z][a-z0-9_-]{1,63}$/.test(resourceType) ||
          !resourceId || resourceId.length > 180 || resourceId === "*" ||
          req.body?.confirmAccess !== true) {
        return res.status(400).json({
          success: false, code: "EXTERNAL_ACCESS_CONSENT_INVALID",
          error: "Confirm access and provide one exact connected account and resource."
        });
      }
      const accountResult = await pool.query(
        `SELECT id, user_id, platform, status, scopes, external_account_id, encrypted_credentials
           FROM connected_accounts
          WHERE id = $1 AND user_id = $2 AND status = 'active'`,
        [accountId, Number(req.user?.id)]
      );
      const account = accountResult.rows[0];
      if (!account) {
        return res.status(404).json({ success: false, code: "CONNECTED_ACCOUNT_NOT_FOUND" });
      }
      const adapter = providerAdapters[String(account.platform || "").toLowerCase()];
      if (!adapter || typeof adapter.verifyResourceAccess !== "function") {
        return res.status(503).json({
          success: false, code: "PROVIDER_RESOURCE_VERIFICATION_UNAVAILABLE",
          error: "This provider cannot yet verify the selected resource. No access was granted."
        });
      }
      const verification = await adapter.verifyResourceAccess({
        account, userId: Number(req.user.id), resourceType, resourceId
      });
      if (verification?.verified !== true || !Array.isArray(verification.providerScopes)) {
        return res.status(403).json({
          success: false, code: "PROVIDER_RESOURCE_ACCESS_NOT_VERIFIED",
          error: "The provider did not verify access to this exact resource."
        });
      }
      const grant = createConsentGrant({
        ownerUserId: Number(req.user.id),
        actorUserId: Number(req.user.id),
        provider: account.platform,
        connectedAccountId: String(account.id),
        resourceType,
        resourceId,
        requestedScopes: req.body?.scopes,
        providerScopes: verification.providerScopes,
        consentAccepted: true,
        resourceOwnershipVerified: true,
        expiresAt: req.body?.expiresAt
      });
      const saved = await repository.create(grant);
      return res.status(201).json({ success: true, grant: saved });
    } catch (error) {
      const status = error?.code === "PROVIDER_SCOPE_EXCEEDS_GRANT" ||
        error?.code === "CONSENT_SCOPE_NOT_SUPPORTED" ||
        error?.code === "CONSENT_SCOPES_INVALID" ||
        error?.code === "CONSENT_EXPIRY_INVALID" ? 400 : 500;
      return res.status(status).json({
        success: false,
        code: error?.code || "EXTERNAL_ACCESS_GRANT_FAILED",
        error: status === 400 ? String(error.message) : "Could not create the access grant."
      });
    }
  });

  router.post("/grants/:grantId/approvals", authenticateToken, stepUpAuth, async (req, res) => {
    try {
      const grantId = String(req.params.grantId || "").trim();
      const action = String(req.body?.action || "").trim().toLowerCase();
      if (!grantId || grantId.length > 80 || req.body?.confirmAction !== true ||
          !HIGH_IMPACT_ACTIONS.has(action) || !ACTION_SCOPE[action]) {
        return res.status(400).json({
          success: false, code: "OWNER_APPROVAL_REQUEST_INVALID",
          error: "Confirm one supported high-impact action explicitly."
        });
      }
      const grant = await repository.get(grantId, req.user?.id);
      if (!grant) return res.status(404).json({ success: false, code: "EXTERNAL_ACCESS_GRANT_NOT_FOUND" });
      if (grant.status !== "active" || Date.parse(grant.expiresAt) <= Date.now() ||
          !grant.scopes.includes(ACTION_SCOPE[action])) {
        return res.status(403).json({ success: false, code: "GRANT_DOES_NOT_AUTHORIZE_ACTION" });
      }
      const approvedAt = new Date();
      const expiresAt = new Date(approvedAt.getTime() + MAX_APPROVAL_TTL_MS);
      const approval = await repository.issueApproval({
        approvalId: crypto.randomUUID(),
        grantId,
        ownerUserId: req.user.id,
        action,
        resourceId: grant.resourceId,
        approvedAt: approvedAt.toISOString(),
        expiresAt: expiresAt.toISOString()
      });
      return res.status(201).json({
        success: true,
        approval: {
          approvalId: approval.approvalId,
          grantId: approval.grantId,
          action: approval.action,
          resourceId: approval.resourceId,
          approvedAt: approval.approvedAt,
          expiresAt: approval.expiresAt,
          singleUse: true
        }
      });
    } catch (error) {
      const status = error?.code === "ACTIVE_GRANT_REQUIRED" ? 403 : 500;
      return res.status(status).json({
        success: false,
        code: error?.code || "OWNER_APPROVAL_CREATE_FAILED",
        error: status === 403 ? "The active grant does not authorize this exact action." : "Could not issue the owner approval."
      });
    }
  });

  router.post("/grants/:grantId/actions", authenticateToken, async (req, res) => {
    let actionRequest = null;
    try {
      const grantId = String(req.params.grantId || "").trim();
      const action = String(req.body?.action || "").trim().toLowerCase();
      const approvalId = String(req.body?.approvalId || "").trim();
      const idempotencyKey = String(req.get("idempotency-key") || "").trim();
      const payload = req.body?.payload ?? {};
      if (!grantId || grantId.length > 80 || !ACTION_SCOPE[action] ||
          (HIGH_IMPACT_ACTIONS.has(action) && !/^[A-Za-z0-9._:-]{12,160}$/.test(idempotencyKey)) ||
          !payload || typeof payload !== "object" || Array.isArray(payload) ||
          Buffer.byteLength(JSON.stringify(payload), "utf8") > 16384) {
        return res.status(400).json({ success: false, code: "EXTERNAL_ACTION_REQUEST_INVALID" });
      }
      const grant = await repository.get(grantId, req.user?.id);
      if (!grant) return res.status(404).json({ success: false, code: "EXTERNAL_ACCESS_GRANT_NOT_FOUND" });
      const accountResult = await pool.query(
        `SELECT id, user_id, platform, status, scopes, external_account_id, encrypted_credentials
           FROM connected_accounts
          WHERE id = $1 AND user_id = $2 AND status = 'active'`,
        [Number(grant.connectedAccountId), Number(req.user?.id)]
      );
      const account = accountResult.rows[0];
      if (!account || String(account.platform).toLowerCase() !== grant.provider) {
        return res.status(403).json({ success: false, code: "CONNECTED_ACCOUNT_NOT_ACTIVE" });
      }
      const adapter = providerAdapters[grant.provider];
      if (!adapter || typeof adapter.verifyResourceAccess !== "function" ||
          typeof adapter.executeAction !== "function") {
        return res.status(503).json({
          success: false, code: "PROVIDER_ACTION_ADAPTER_UNAVAILABLE",
          error: "This provider has no verified action adapter. No action was executed."
        });
      }
      const verification = await adapter.verifyResourceAccess({
        account, userId: Number(req.user.id),
        resourceType: grant.resourceType, resourceId: grant.resourceId, action
      });
      if (verification?.verified !== true || !Array.isArray(verification.providerScopes)) {
        return res.status(403).json({ success: false, code: "PROVIDER_RESOURCE_ACCESS_NOT_VERIFIED" });
      }
      // Check both grant and live provider scopes before consuming a one-time approval.
      if (!grant.scopes.includes(ACTION_SCOPE[action]) ||
          !verification.providerScopes.includes(ACTION_SCOPE[action])) {
        return res.status(403).json({ success: false, code: "PROVIDER_SCOPE_NOT_AUTHORIZED" });
      }
      if (HIGH_IMPACT_ACTIONS.has(action) && !approvalId) {
        return res.status(403).json({ success: false, code: "FRESH_OWNER_APPROVAL_REQUIRED" });
      }
      if (HIGH_IMPACT_ACTIONS.has(action)) {
        actionRequest = await repository.claimActionRequest({
          ownerUserId: Number(req.user.id),
          grantId,
          idempotencyKey,
          action,
          resourceId: grant.resourceId
        });
        if (!actionRequest.claimed) {
          return res.status(409).json({ success: false, code: "EXTERNAL_ACTION_DUPLICATE_REQUEST" });
        }
      }
      let approval = null;
      if (HIGH_IMPACT_ACTIONS.has(action)) {
        approval = await repository.consumeApproval({
          approvalId, grantId, ownerUserId: req.user.id, action, resourceId: grant.resourceId
        });
        if (!approval) {
          await repository.finishActionRequest({ requestId: actionRequest.requestId, ownerUserId: req.user.id, status: "failed" });
          return res.status(403).json({ success: false, code: "FRESH_OWNER_APPROVAL_REQUIRED" });
        }
      }
      const decision = evaluateConsentAction({
        grant, actorUserId: req.user.id, provider: grant.provider,
        connectedAccountId: grant.connectedAccountId,
        resourceType: grant.resourceType, resourceId: grant.resourceId,
        action, providerScopes: verification.providerScopes,
        resourceOwnershipVerified: true, approval
      });
      if (!decision.allowed) {
        if (actionRequest?.claimed) {
          await repository.finishActionRequest({ requestId: actionRequest.requestId, ownerUserId: req.user.id, status: "failed" });
        }
        return res.status(403).json({ success: false, code: decision.code });
      }
      await repository.recordActionEvent({
        ownerUserId: Number(req.user.id), provider: grant.provider,
        resourceId: grant.resourceId, action, status: "authorized",
        metadata: { grantId, approvalId: approval?.approvalId || null, idempotencyKey: idempotencyKey || null }
      });
      const result = await adapter.executeAction({
        account, grant, action, payload,
        idempotencyKey: idempotencyKey || null,
        actorUserId: Number(req.user.id)
      });
      await repository.recordActionEvent({
        ownerUserId: Number(req.user.id), provider: grant.provider,
        resourceId: grant.resourceId, action, status: "success",
        metadata: { grantId, approvalId: approval?.approvalId || null }
      });
      if (actionRequest?.claimed) {
        await repository.finishActionRequest({ requestId: actionRequest.requestId, ownerUserId: req.user.id, status: "succeeded" });
      }
      return res.json({
        success: true, action, resourceId: grant.resourceId,
        result: sanitizeProviderResult(result), audit: decision.audit
      });
    } catch (error) {
      if (actionRequest?.claimed) {
        try {
          await repository.finishActionRequest({ requestId: actionRequest.requestId, ownerUserId: req.user.id, status: "failed" });
        } catch {}
      }
      const status = error?.code === "ACTIVE_GRANT_REQUIRED" ? 403 : 500;
      return res.status(status).json({
        success: false,
        code: status === 403 ? error.code : "EXTERNAL_ACTION_FAILED",
        error: status === 403 ? "The active grant does not authorize this exact action." : "The provider action did not complete successfully."
      });
    }
  });

  router.delete("/grants/:grantId", authenticateToken, async (req, res) => {
    try {
      const grantId = String(req.params.grantId || "").trim();
      if (!grantId || grantId.length > 80) {
        return res.status(400).json({ success: false, code: "GRANT_ID_INVALID" });
      }
      const grant = await repository.revoke(grantId, req.user?.id);
      if (!grant) return res.status(404).json({ success: false, code: "EXTERNAL_ACCESS_GRANT_NOT_FOUND" });
      return res.json({ success: true, grant });
    } catch {
      return res.status(500).json({ success: false, code: "EXTERNAL_ACCESS_REVOKE_FAILED" });
    }
  });

  return router;
}

module.exports = { createExternalAccessRouter };
