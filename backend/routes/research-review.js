"use strict";

const crypto = require("node:crypto");
const express = require("express");

function createResearchReviewRouter({ repository, worker = null, getWorkerState = null, implementationApprovalService = null, verifyGitHubActionsToken = null, authenticateToken, ownerUserId = "", ownerEmail = "", ingestToken = "" } = {}) {
  if (!repository || typeof repository.ingest !== "function" ||
      typeof repository.getCounts !== "function" ||
      typeof authenticateToken !== "function") {
    throw new TypeError("Research review routes require a repository and authentication middleware");
  }
  const ownerId = String(ownerUserId || "").trim();
  const configuredOwnerEmail = String(ownerEmail || "").trim().toLowerCase();
  const isOwnerSession = (user) => Boolean(user && ownerId && (
    String(user.id || "") === ownerId ||
    (configuredOwnerEmail && String(user.email || "").trim().toLowerCase() === configuredOwnerEmail)
  ));
  const router = express.Router();

  const serviceToken = String(ingestToken || "").trim();
  router.use(async (req, res, next) => {
    const authorization = String(req.headers?.authorization || "");
    const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    if (serviceToken && supplied) {
      const left = Buffer.from(supplied);
      const right = Buffer.from(serviceToken);
      if (left.length === right.length && crypto.timingSafeEqual(left, right)) return next();
    }
    if (typeof verifyGitHubActionsToken === "function" && supplied) {
      try {
        const verified = await verifyGitHubActionsToken(supplied);
        if (verified?.verified === true) {
          req.researchWorkflowIdentity = verified;
          return next();
        }
      } catch {
        // Invalid OIDC tokens receive no special trust; owner-session auth below
        // remains the only fallback.
      }
    }
    return authenticateToken(req, res, () => {
      if (!isOwnerSession(req.user)) {
        return res.status(403).json({
          success: false, code: "RESEARCH_REVIEW_OWNER_ONLY",
          error: "Only the configured platform owner or trusted research workflow may access this endpoint."
        });
      }
      return next();
    });
  });

  router.get("/status", async (_req, res) => {
    try {
      const counts = await repository.getCounts();
      return res.json({
        success: true,
        queue: counts,
        worker: getWorkerState?.() || worker?.getRuntimeState?.() || { running: false, enabled: false },
        dispatchMode: "read_only_research_review",
        implementationAuthorized: false,
        productionChangeAllowed: false
      });
    } catch (error) {
      return res.status(503).json({
        success: false, code: "RESEARCH_REVIEW_STATUS_UNAVAILABLE",
        error: String(error?.message || error).slice(0, 300)
      });
    }
  });

  router.post("/:taskId/approve-implementation", (req, res, next) => {
    // Workflow OIDC and service tokens can ingest/read research only. They can
    // never approve a build; approval requires an authenticated owner session.
    if (!isOwnerSession(req.user)) {
      return res.status(403).json({
        success: false, code: "RESEARCH_IMPLEMENTATION_OWNER_REQUIRED",
        error: "An authenticated platform-owner session is required to approve implementation."
      });
    }
    return next();
  }, async (req, res) => {
    if (!implementationApprovalService || typeof implementationApprovalService.approve !== "function") {
      return res.status(503).json({
        success: false, code: "RESEARCH_IMPLEMENTATION_APPROVAL_UNAVAILABLE",
        error: "The Software Factory approval service is not configured."
      });
    }
    try {
      const result = await implementationApprovalService.approve({
        researchTaskId: String(req.params.taskId || ""),
        authenticatedOwnerId: ownerId,
        userId: req.user.id,
        approvalPhrase: req.body?.approvalPhrase,
        scope: req.body?.scope
      });
      return res.status(202).json({
        success: true, approval: result, candidateOnly: true,
        productionChanged: false, merged: false, deployed: false
      });
    } catch (error) {
      const status = error?.code === "RESEARCH_IMPLEMENTATION_IN_PROGRESS" ? 409 :
        error?.code === "RESEARCH_IMPLEMENTATION_OWNER_REQUIRED" ? 403 :
        error instanceof TypeError || error instanceof RangeError ? 400 :
        error?.code?.startsWith("RESEARCH_") ? 409 : 503;
      return res.status(status).json({
        success: false,
        code: error?.code || "RESEARCH_IMPLEMENTATION_APPROVAL_FAILED",
        error: String(error?.message || error).slice(0, 300)
      });
    }
  });

  router.post("/ingest", async (req, res) => {
    try {
      const queue = req.body?.queue && typeof req.body.queue === "object" ? req.body.queue : req.body;
      const result = await repository.ingest(queue);
      return res.status(202).json({
        success: true, ...result,
        queuedForReview: true,
        agentsDispatched: false,
        implementationAuthorized: false,
        productionChangeAllowed: false
      });
    } catch (error) {
      const status = error instanceof TypeError || error instanceof RangeError ? 400 : 503;
      return res.status(status).json({
        success: false,
        code: error?.code || "RESEARCH_REVIEW_INGEST_FAILED",
        error: String(error?.message || error).slice(0, 300)
      });
    }
  });

  return router;
}

module.exports = { createResearchReviewRouter };
