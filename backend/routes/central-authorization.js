"use strict";

const express = require("express");

function createCentralAuthorizationRouter({ store, authenticateToken } = {}) {
  if (!store) throw new Error("Central authorization store is required.");
  if (typeof authenticateToken !== "function") throw new Error("Authentication middleware is required.");
  const router = express.Router();
  router.use(authenticateToken);

  function ownerId(req) {
    const id = Number(req.user?.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Authenticated user is required.");
    return id;
  }

  router.get("/permissions", async (req, res) => {
    try {
      return res.json({ success: true, permissions: await store.listToolPermissions({ userId: ownerId(req) }) });
    } catch {
      return res.status(401).json({ success: false, error: "AUTHENTICATION_REQUIRED" });
    }
  });

  router.put("/permissions/:toolName", async (req, res) => {
    try {
      const id = ownerId(req);
      const permission = await store.grantToolPermission({
        userId: id, grantedBy: id, toolName: req.params.toolName,
        reason: req.body?.reason, expiresAt: req.body?.expiresAt ?? null
      });
      return res.json({ success: true, permission });
    } catch (error) {
      return res.status(400).json({ success: false, error: "PERMISSION_GRANT_REJECTED", message: String(error?.message || error).slice(0, 200) });
    }
  });

  router.delete("/permissions/:toolName", async (req, res) => {
    try {
      const permission = await store.revokeToolPermission({
        userId: ownerId(req), toolName: req.params.toolName, reason: req.body?.reason
      });
      return res.json({ success: true, revoked: Boolean(permission), permission });
    } catch {
      return res.status(400).json({ success: false, error: "PERMISSION_REVOKE_REJECTED" });
    }
  });

  router.get("/approvals", async (req, res) => {
    try {
      const approvals = await store.listApprovalRequests({
        userId: ownerId(req), taskId: req.query.taskId ?? null
      });
      return res.json({ success: true, approvals });
    } catch {
      return res.status(400).json({ success: false, error: "APPROVAL_LOOKUP_FAILED" });
    }
  });

  router.post("/approvals/:approvalId/decision", async (req, res) => {
    try {
      const approval = await store.decideApproval({
        approvalId: req.params.approvalId, userId: ownerId(req),
        decision: req.body?.decision, reason: req.body?.reason
      });
      if (!approval) return res.status(409).json({ success: false, error: "APPROVAL_NOT_PENDING_OR_NOT_OWNED" });
      return res.json({ success: true, approval });
    } catch {
      return res.status(400).json({ success: false, error: "APPROVAL_DECISION_REJECTED" });
    }
  });

  return router;
}

module.exports = { createCentralAuthorizationRouter };
