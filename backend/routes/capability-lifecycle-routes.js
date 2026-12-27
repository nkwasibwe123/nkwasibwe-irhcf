"use strict";

const express = require("express");
const { createCapabilityLifecycleRuntime } = require("../capabilities/capability-lifecycle-runtime");
const { createCapabilityLifecycleAdapters } = require("../capabilities/lifecycle-ai-adapters");
const { runIsolatedCommand } = require("../capabilities/sandbox-runner");
const { authorizeCandidateBuild } = require("../core/autonomy-control-enforcement");

function createCapabilityLifecycleRouter({
  pool,
  search,
  generateText,
  runner = runIsolatedCommand,
  authenticateToken,
  zeroCostMode = true,
  emergencyStop = false
} = {}) {
  if (typeof authenticateToken !== "function") throw new TypeError("Authentication middleware is required.");
  const router = express.Router();
  const emergencyStopActive = () => {
    try { return typeof emergencyStop === "function" ? emergencyStop() === true : emergencyStop === true; }
    catch { return true; }
  };
  const adapters = createCapabilityLifecycleAdapters({ search, generateText, runner });
  const runtime = createCapabilityLifecycleRuntime({ pool, adapters, shouldStop: emergencyStopActive });
  const adapterAvailable = typeof search === "function" &&
    typeof generateText === "function" && typeof runner === "function";

  router.post("/", authenticateToken, async (req, res) => {
    const capability = String(req.body?.capability || "").trim().toLowerCase();
    const goal = String(req.body?.goal || "").trim();
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(capability) || !goal) {
      return res.status(400).json({ success: false, code: "INVALID_CAPABILITY_REQUEST", error: "Provide a safe capability identifier and a clear goal." });
    }

    const control = authorizeCandidateBuild({
      actorId: req.user?.id,
      capability,
      confirmed: req.body?.confirmCandidateBuild === true,
      adapterAvailable,
      emergencyStop: emergencyStopActive(),
      zeroCostMode
    });
    if (!control.allowed) {
      return res.status(control.code === "EXPLICIT_CONFIRMATION_REQUIRED" ? 428 : 403).json({
        success: false,
        code: control.code,
        error: control.reason,
        lifecycleStarted: false,
        productionChanged: false
      });
    }

    try {
      const { record, completion } = await runtime.start({
        capability,
        goal: goal.slice(0, 2000),
        reason: String(req.body?.reason || "").slice(0, 2000),
        constraints: [
          ...(Array.isArray(req.body?.constraints) ? req.body.constraints.slice(0, 29) : []),
          "Authorized only for an unpublished candidate in the authenticated owner's workspace.",
          "No deployment, production mutation, credential change, publication, merge or paid usage."
        ],
        explicitDeploymentAuthorization: false,
        ownerUserId: Number(req.user?.id)
      });
      completion.catch(error => {
        console.error("[capability-lifecycle] background run failed", {
          lifecycleId: record.id,
          code: error?.code || "CAPABILITY_LIFECYCLE_FAILED"
        });
      });
      return res.status(202).json({
        success: true,
        accepted: true,
        controlId: control.controlId,
        lifecycleId: record.id,
        lifecycle: record,
        statusUrl: req.baseUrl + "/" + encodeURIComponent(record.id),
        deploymentPerformed: false,
        productionChanged: false
      });
    } catch (error) {
      const record = error?.lifecycleRecord;
      return res.status(503).json({
        success: false,
        code: error?.code || "CAPABILITY_LIFECYCLE_FAILED",
        error: String(error?.message || "Capability lifecycle failed").slice(0, 1000),
        lifecycleId: error?.lifecycleId || null,
        lifecycle: record ? { id: record.id, status: record.status, stage: record.stage, blockers: record.blockers } : null,
        productionChanged: false
      });
    }
  });

  router.get("/:id", authenticateToken, async (req, res) => {
    try {
      const record = await runtime.store.get(String(req.params.id || ""));
      if (!record || Number(record.ownerUserId) !== Number(req.user?.id)) {
        return res.status(404).json({ success: false, code: "LIFECYCLE_NOT_FOUND", error: "Lifecycle record not found." });
      }
      return res.json({ success: true, lifecycle: record, deploymentPerformed: record.deployment?.attempted === true, productionChanged: false });
    } catch {
      return res.status(500).json({ success: false, code: "LIFECYCLE_READ_FAILED", error: "Unable to read lifecycle record." });
    }
  });
  return router;
}

module.exports = { createCapabilityLifecycleRouter };
