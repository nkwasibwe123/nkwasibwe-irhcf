"use strict";

const express = require("express");

const MAX_REQUIREMENTS = 100;
const MAX_DESCRIPTION_LENGTH = 10000;
const MAX_REQUEST_ID_LENGTH = 128;

function normalizeRequest(body) {
  const requestId = typeof body?.requestId === "string" ? body.requestId.trim() : "";
  const description = typeof body?.description === "string" ? body.description.trim() : "";
  const requirements = body?.requirements;

  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(requestId)) {
    const error = new Error("A valid requestId is required.");
    error.statusCode = 400;
    throw error;
  }
  if (!description || description.length > MAX_DESCRIPTION_LENGTH) {
    const error = new Error("description must contain 1 to 10000 characters.");
    error.statusCode = 400;
    throw error;
  }
  if (!Array.isArray(requirements) || requirements.length < 1 || requirements.length > MAX_REQUIREMENTS) {
    const error = new Error("requirements must contain between 1 and 100 items.");
    error.statusCode = 400;
    throw error;
  }

  const seen = new Set();
  const cleanRequirements = requirements.map((item) => {
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    const text = typeof item?.text === "string" ? item.text.trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id) || !text || text.length > 2000 || seen.has(id)) {
      const error = new Error("Each requirement needs a unique valid id and text of at most 2000 characters.");
      error.statusCode = 400;
      throw error;
    }
    seen.add(id);
    return { id, text };
  });

  return { requestId, description, requirements: cleanRequirements };
}

function createWorkflowLauncherRouter({
  authenticateToken,
  fetchImpl = globalThis.fetch,
  env = process.env
}) {
  if (typeof authenticateToken !== "function") {
    throw new Error("Workflow launcher requires the application's authentication middleware.");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Workflow launcher requires fetch.");
  }

  const router = express.Router();

  // A run ID is not authorization. Fetch the provider record and verify
  // that its immutable launch input belongs to the authenticated account.
  router.get("/runs/:runId", authenticateToken, async (req, res) => {
    const userId = req.user?.id;
    const runId = String(req.params?.runId || "");
    if (!userId) {
      return res.status(401).json({
        success: false,
        code: "WORKFLOW_AUTH_IDENTITY_MISSING",
        error: "A verified account identity is required."
      });
    }
    if (!/^frn-[A-Za-z0-9]+$/.test(runId)) {
      return res.status(400).json({
        success: false,
        code: "WORKFLOW_RUN_ID_INVALID",
        error: "A valid workflow run ID is required."
      });
    }
    const apiKey = String(env.RENDER_API_KEY || "");
    if (!apiKey) {
      return res.status(503).json({
        success: false,
        code: "WORKFLOW_LAUNCHER_DISABLED",
        error: "Workflow status is not configured."
      });
    }
    try {
      const response = await fetchImpl("https://api.render.com/v1/flow-runs/" + encodeURIComponent(runId), {
        method: "GET",
        headers: {
          authorization: "Bearer " + apiKey,
          accept: "application/json"
        },
        signal: AbortSignal.timeout(10000),
        redirect: "error"
      });
      if (response.status === 404) {
        return res.status(404).json({
          success: false,
          code: "WORKFLOW_RUN_NOT_FOUND",
          error: "Workflow run was not found."
        });
      }
      if (!response.ok) {
        return res.status(response.status === 429 ? 429 : 503).json({
          success: false,
          code: "WORKFLOW_STATUS_UNAVAILABLE",
          error: "Workflow status could not be retrieved."
        });
      }
      const details = await response.json();
      const launchInput = Array.isArray(details?.input) ? details.input[0] : details?.input;
      const ownerId = launchInput?.userId;
      if (String(ownerId || "") !== String(userId)) {
        return res.status(404).json({
          success: false,
          code: "WORKFLOW_RUN_NOT_FOUND",
          error: "Workflow run was not found."
        });
      }
      const allowedStatuses = new Set(["pending", "running", "succeeded", "failed", "canceled", "paused", "suspended", "sleeping"]);
      return res.status(200).json({
        success: true,
        run: {
          id: runId,
          status: allowedStatuses.has(details.status) ? details.status : "unknown",
          startedAt: details.startedAt || null,
          completedAt: details.completedAt || null,
          result: details.status === "succeeded" ? details.results ?? null : null,
          error: details.status === "failed" ? String(details.error || "Workflow failed.").slice(0, 500) : null
        }
      });
    } catch (error) {
      console.error("[WORKFLOW LAUNCHER] Status lookup failed:", String(error?.message || error).slice(0, 300));
      return res.status(503).json({
        success: false,
        code: "WORKFLOW_STATUS_UNAVAILABLE",
        error: "Workflow status could not be retrieved."
      });
    }
  });

  router.post("/runs", authenticateToken, async (req, res) => {
    let clean;
    try {
      clean = normalizeRequest(req.body);
    } catch (error) {
      return res.status(error.statusCode || 400).json({
        success: false,
        code: "WORKFLOW_REQUEST_INVALID",
        error: error.message
      });
    }

    // Identity is derived only from authenticateToken's database-backed req.user.
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        code: "WORKFLOW_AUTH_IDENTITY_MISSING",
        error: "A verified account identity is required."
      });
    }

    const apiKey = String(env.RENDER_API_KEY || "");
    const flowSlug = String(env.IRHCF_RENDER_FLOW_SLUG || "");
    if (!apiKey || !/^\S+\/\S+$/.test(flowSlug)) {
      return res.status(503).json({
        success: false,
        code: "WORKFLOW_LAUNCHER_DISABLED",
        error: "Workflow launching is not configured."
      });
    }

    const input = {
      ...clean,
      userId: String(userId),
      ...(typeof req.body?.sessionId === "string" && req.body.sessionId.trim()
        ? { sessionId: req.body.sessionId.trim().slice(0, 255) }
        : {})
    };

    try {
      const response = await fetchImpl("https://api.render.com/v1/flow-runs", {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          accept: "application/json"
        },
        body: JSON.stringify({
          flow: flowSlug,
          // Render Workflows REST API expects positional flow arguments as an array.
          // The flow signature is (ctx, request), so the single user request is input[0].
          input: [input],
          idempotencyKey: `irhcf:${userId}:${clean.requestId}`.slice(0, 255)
        }),
        signal: AbortSignal.timeout(10000),
        redirect: "error"
      });

      if (!response.ok) {
        const status = response.status;
        return res.status(status === 429 ? 429 : status >= 500 ? 503 : 502).json({
          success: false,
          code: "WORKFLOW_PROVIDER_REJECTED",
          error: "The workflow provider did not accept the run."
        });
      }

      const started = await response.json();
      if (!started?.id || typeof started.id !== "string") {
        return res.status(502).json({
          success: false,
          code: "WORKFLOW_PROVIDER_RESPONSE_INVALID",
          error: "The workflow provider returned an invalid run reference."
        });
      }

      return res.status(202).json({
        success: true,
        runId: started.id,
        status: started.status || "pending",
        requestId: clean.requestId
      });
    } catch (error) {
      console.error("[WORKFLOW LAUNCHER] Start failed:", String(error?.message || error).slice(0, 300));
      return res.status(503).json({
        success: false,
        code: "WORKFLOW_PROVIDER_UNAVAILABLE",
        error: "Could not start the workflow. Retry with the same requestId."
      });
    }
  });

  return router;
}

module.exports = { createWorkflowLauncherRouter, normalizeRequest };
