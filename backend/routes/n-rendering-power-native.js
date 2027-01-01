"use strict";

const express = require("express");
const { CAPABILITIES, SERVICE_TYPES, RUNTIMES, validateServiceSpec, classifyOperationCost } = require("../core/n-rendering-power-contracts");

function createNativeNRenderingPowerRouter({ authenticateToken, ownerDbUserId = "", store = null } = {}) {
  if (typeof authenticateToken !== "function") throw new Error("Native N-RP requires authentication middleware.");
  const router = express.Router();
  router.use(authenticateToken, (req, res, next) => {
    res.set("Cache-Control", "no-store, max-age=0");
    if (!ownerDbUserId || String(req.user?.id || "") !== String(ownerDbUserId)) {
      return res.status(403).json({ success: false, code: "N_RP_OWNER_ONLY", error: "Native N-RP administration is restricted to the configured platform owner." });
    }
    return next();
  });
  const run = handler => async (req, res, next) => {
    try { return await handler(req, res); } catch (error) {
      if (error?.code === "23505") return res.status(409).json({ success: false, code: "N_RP_RESOURCE_CONFLICT", error: "A resource with that name already exists in this scope." });
      return next(error);
    }
  };
  router.get("/capabilities", (_req, res) => {
    const counts = CAPABILITIES.reduce((acc, item) => { acc[item.state] = (acc[item.state] || 0) + 1; return acc; }, {});
    return res.json({ success: true, platform: "NKWASIBWE N Rendering Power", mode: "native-control-plane-foundation", providerIndependent: true, renderComCompatibility: "separate-optional-adapter", counts, capabilities: CAPABILITIES });
  });
  router.get("/service-types", (_req, res) => res.json({ success: true, serviceTypes: SERVICE_TYPES, runtimes: RUNTIMES }));
  router.post("/services/validate", (req, res) => {
    const result = validateServiceSpec(req.body?.spec);
    return res.status(result.valid ? 200 : 400).json({ success: result.valid, ...result });
  });
  router.post("/cost-policy/check", (req, res) => {
    const result = classifyOperationCost({ costClass: req.body?.costClass, explicitlyApproved: false });
    return res.status(result.allowed ? 200 : 403).json({ success: result.allowed, ...result, policy: "zero-cost-by-default" });
  });

  // Durable native resource metadata. Saving a spec never starts a build or provisions compute.
  if (store) {
    router.get("/projects", run(async (req, res) => res.json({ success: true, projects: await store.listProjects(req.user.id) })));
    router.post("/projects", run(async (req, res) => {
      const project = await store.createProject(req.user.id, req.body || {});
      return res.status(201).json({ success: true, project });
    }));
    router.get("/projects/:projectId/environments", run(async (req, res) => {
      const environments = await store.listEnvironments(req.user.id, req.params.projectId);
      return res.json({ success: true, environments });
    }));
    router.post("/projects/:projectId/environments", run(async (req, res) => {
      const environment = await store.createEnvironment(req.user.id, req.params.projectId, req.body || {});
      return res.status(201).json({ success: true, environment });
    }));
    router.get("/environments/:environmentId/services", run(async (req, res) => {
      const services = await store.listServices(req.user.id, req.params.environmentId);
      return res.json({ success: true, services });
    }));
    router.post("/environments/:environmentId/services", run(async (req, res) => {
      const validation = validateServiceSpec(req.body?.spec);
      if (!validation.valid) return res.status(400).json({ success: false, ...validation });
      const service = await store.createService(req.user.id, req.params.environmentId, validation.normalized);
      return res.status(201).json({ success: true, service, executable: false, provisioningStarted: false });
    }));
  }
  return router;
}

module.exports = { createNativeNRenderingPowerRouter };