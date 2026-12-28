"use strict";

const express = require("express");

function createGitHubAppRouter({ client, authenticateToken, ownerUserId = "" } = {}) {
  if (!client?.getStatus || typeof authenticateToken !== "function") {
    throw new Error("GitHub App routes require a client and authentication.");
  }
  const router = express.Router();
  const ownerId = String(ownerUserId || "").trim();

  router.use(authenticateToken, (req, res, next) => {
    if (!ownerId || String(req.user?.id || "") !== ownerId) {
      return res.status(403).json({ success: false, code: "GITHUB_APP_OWNER_ONLY", error: "Only the configured platform owner may manage the GitHub App." });
    }
    return next();
  });

  router.post("/verify", async (req, res) => {
    try {
      if (typeof client.verifyInstallation !== "function") {
        return res.status(501).json({ success: false, code: "GITHUB_APP_VERIFICATION_UNAVAILABLE" });
      }
      const verification = await client.verifyInstallation();
      return res.json({ success: true, verification });
    } catch (error) {
      return res.status(error?.code === "GITHUB_APP_NOT_CONFIGURED" ? 503 :
        error?.code === "GITHUB_APP_PERMISSIONS_INSUFFICIENT" ? 409 : 502).json({
        success: false,
        code: error?.code || "GITHUB_APP_VERIFICATION_FAILED",
        error: String(error?.message || error).slice(0, 300),
        missingPermissions: Array.isArray(error?.missingPermissions) ? error.missingPermissions : undefined
      });
    }
  });

  router.get("/status", (req, res) => res.json({
    success: true,
    githubApp: client.getStatus(),
    operations: ["create-branch", "commit-candidate-file", "open-draft-pull-request"],
    productionDeployment: false,
    automaticMerge: false
  }));

  router.post("/branches", async (req, res) => {
    try {
      const result = await client.createBranch({ branch: req.body?.branch, fromSha: req.body?.fromSha });
      return res.status(201).json({ success: true, branch: result?.ref || null });
    } catch (error) {
      return res.status(error?.code === "GITHUB_APP_NOT_CONFIGURED" ? 503 : 400).json({
        success: false, code: error?.code || "GITHUB_APP_BRANCH_FAILED",
        error: String(error?.message || error).slice(0, 300)
      });
    }
  });

  router.put("/candidate-file", async (req, res) => {
    try {
      const result = await client.putFile({
        branch: req.body?.branch, path: req.body?.path, content: req.body?.content,
        message: req.body?.message, sha: req.body?.sha ?? null
      });
      return res.status(200).json({ success: true, path: result?.content?.path || req.body?.path, commit: result?.commit?.sha || null });
    } catch (error) {
      return res.status(error?.code === "GITHUB_APP_NOT_CONFIGURED" ? 503 : 400).json({
        success: false, code: error?.code || "GITHUB_APP_FILE_COMMIT_FAILED",
        error: String(error?.message || error).slice(0, 300)
      });
    }
  });

  router.post("/pull-requests", async (req, res) => {
    try {
      const result = await client.createPullRequest({
        title: req.body?.title, head: req.body?.head, base: req.body?.base || "main",
        body: req.body?.body || "Generated candidate. Human review and passing CI are required; this PR is not auto-merged or deployed."
      });
      return res.status(201).json({ success: true, number: result?.number || null, url: result?.html_url || null, draft: result?.draft === true });
    } catch (error) {
      return res.status(error?.code === "GITHUB_APP_NOT_CONFIGURED" ? 503 : 400).json({
        success: false, code: error?.code || "GITHUB_APP_PR_FAILED",
        error: String(error?.message || error).slice(0, 300)
      });
    }
  });

  return router;
}

module.exports = { createGitHubAppRouter };
