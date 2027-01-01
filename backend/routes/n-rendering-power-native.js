"use strict";

const express = require("express");
const { CAPABILITIES, SERVICE_TYPES, RUNTIMES, validateServiceSpec, classifyOperationCost } = require("../core/n-rendering-power-contracts");
const { createNativeProviderRegistry } = require("../core/n-rendering-power-native-providers");

function createNativeNRenderingPowerRouter({ authenticateToken, ownerDbUserId = "", store = null, providerRegistry = createNativeProviderRegistry(), buildMonitor = null, releaseMonitor = null, buildWorker = null } = {}) {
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
      if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) {
        return res.status(error.status).json({ success: false, code: error.code || "N_RP_REQUEST_REJECTED", error: error.message || "Request rejected.", ...(error.details ? { details: error.details } : {}) });
      }
      return next(error);
    }
  };
  router.get("/capabilities", (_req, res) => {
    const counts = CAPABILITIES.reduce((acc, item) => { acc[item.state] = (acc[item.state] || 0) + 1; return acc; }, {});
    return res.json({ success: true, platform: "NKWASIBWE N Rendering Power", mode: "native-control-plane-foundation", providerIndependent: true, renderComCompatibility: "separate-optional-adapter", secretVaultKeyPresent: Boolean(process.env.N_RP_SECRET_ENCRYPTION_KEY), counts, capabilities: CAPABILITIES });
  });
  router.get("/service-types", (_req, res) => res.json({ success: true, serviceTypes: SERVICE_TYPES, runtimes: RUNTIMES }));
  router.get("/providers/readiness", (_req, res) => res.json({ success: true, providers: providerRegistry.list(), readiness: providerRegistry.readiness() }));
  router.get("/releases/monitor", (_req, res) => res.json({
    success: true,
    monitor: releaseMonitor?.getRuntimeState?.() || { active: false, lastError: "Release monitor unavailable." },
    queue: { count: releaseMonitor?.getRuntimeState?.().lastResult?.queueCount ?? null },
    executionEnabled: false
  }));
  router.get("/builds/monitor", (_req, res) => res.json({
    success: true,
    monitor: buildMonitor?.getRuntimeState?.() || { active: false, running: false, mode: "unavailable", executionEnabled: false },
    worker: buildWorker?.getRuntimeState?.() || { active: false, running: false, mode: "unavailable", executionEnabled: false },
    claimEnabled: store?.buildClaimsEnabled === true,
    provenanceVerifierConfigured: store?.buildProvenanceVerifierConfigured === true,
    executionEnabled: false
  }));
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
    if (typeof store.getOwnerResourceQuota === "function") {
      router.get("/quota", run(async (req, res) => res.json({ success: true, policy: "owner-aggregate-hard-limits", ...(await store.getOwnerResourceQuota(req.user.id)) })));
    }
    router.get("/projects", run(async (req, res) => res.json({ success: true, projects: await store.listProjects(req.user.id) })));
    router.get("/inventory", run(async (req, res) => {
      const projects = await store.listProjects(req.user.id);
      const inventory = await Promise.all(projects.map(async project => {
        const environments = await store.listEnvironments(req.user.id, project.id);
        const withServices = await Promise.all(environments.map(async environment => ({
          ...environment,
          services: await store.listServices(req.user.id, environment.id)
        })));
        return { ...project, environments: withServices };
      }));
      const environmentCount = inventory.reduce((total, project) => total + project.environments.length, 0);
      const serviceCount = inventory.reduce((total, project) => total + project.environments.reduce((sum, environment) => sum + environment.services.length, 0), 0);
      return res.json({
        success: true,
        inventory,
        counts: { projects: inventory.length, environments: environmentCount, services: serviceCount },
        provisioningStarted: false,
        executionStarted: false
      });
    }));
    router.post("/projects", run(async (req, res) => {
      const project = await store.createProject(req.user.id, req.body || {});
      return res.status(201).json({ success: true, project });
    }));
    router.get("/projects/:projectId/audit", run(async (req, res) => {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.projectId)) return res.status(400).json({ success: false, code: "N_RP_INVALID_PROJECT_ID" });
      const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
      const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0 || offset > 10000) {
        return res.status(400).json({ success: false, code: "N_RP_INVALID_AUDIT_PAGINATION" });
      }
      const events = await store.listAuditEvents(req.user.id, req.params.projectId, limit, offset);
      return res.json({ success: true, events, limit, offset });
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
    router.get("/services/:serviceId", run(async (req, res) => {
      const service = await store.getService(req.user.id, req.params.serviceId);
      if (!service) return res.status(404).json({ success: false, code: "N_RP_SERVICE_NOT_FOUND" });
      return res.json({ success: true, service });
    }));
    router.patch("/services/:serviceId/spec", run(async (req, res) => {
      const validation = validateServiceSpec(req.body?.spec);
      if (!validation.valid) return res.status(400).json({ success: false, ...validation });
      const service = await store.updateServiceSpec(req.user.id, req.params.serviceId, req.body?.expectedVersion, validation.normalized);
      return res.json({ success: true, service, deploymentRequired: true, executionStarted: false });
    }));
    router.get("/services/:serviceId/spec/revisions", run(async (req, res) => {
      const service = await store.getService(req.user.id, req.params.serviceId);
      if (!service) return res.status(404).json({ success: false, code: "N_RP_SERVICE_NOT_FOUND" });
      const revisions = await store.listServiceSpecRevisions(req.user.id, req.params.serviceId);
      return res.json({ success: true, revisions });
    }));
    router.get("/services/:serviceId/secrets", run(async (req, res) => {
      const secrets = await store.listServiceSecretNames(req.user.id, req.params.serviceId);
      return res.json({ success: true, secrets: secrets.map(secret => ({ name: secret.name, created_at: secret.created_at, updated_at: secret.updated_at })) });
    }));
    router.put("/services/:serviceId/secrets/:name", run(async (req, res) => {
      const secret = await store.putServiceSecret(req.user.id, req.params.serviceId, req.params.name, req.body?.value);
      return res.status(200).json({ success: true, secret: { name: secret.name, updated_at: secret.updated_at }, valueReturned: false });
    }));
    router.delete("/services/:serviceId/secrets/:name", run(async (req, res) => {
      if (req.body?.confirmName !== req.params.name) return res.status(400).json({ success: false, code: "N_RP_SECRET_DELETE_CONFIRMATION_REQUIRED" });
      const result = await store.deleteServiceSecret(req.user.id, req.params.serviceId, req.params.name);
      return res.json({ success: true, ...result });
    }));
    router.post("/environments/:environmentId/services", run(async (req, res) => {
      const validation = validateServiceSpec(req.body?.spec);
      if (!validation.valid) return res.status(400).json({ success: false, ...validation });
      const service = await store.createService(req.user.id, req.params.environmentId, validation.normalized);
      return res.status(201).json({ success: true, service, executable: false, provisioningStarted: false });
    }));

    router.post("/services/:serviceId/rollback", run(async (req, res) => {
      const targetDeploymentId = req.body?.targetDeploymentId;
      if (typeof targetDeploymentId !== "string" || !/^[0-9a-f-]{36}$/i.test(targetDeploymentId)) {
        return res.status(400).json({ success: false, code: "N_RP_INVALID_ROLLBACK_TARGET" });
      }
      const idempotencyKey = req.get("Idempotency-Key") || req.body?.idempotencyKey;
      const deployment = await store.createRollbackDeployment(req.user.id, req.params.serviceId, targetDeploymentId, idempotencyKey);
      return res.status(deployment.idempotentReplay ? 200 : 202).json({
        success: true, deployment, rollbackQueued: true,
        artifactRebuilt: false, executionStarted: false, runtimeProvisioningStarted: false,
        message: "A new release using the previous healthy immutable artifact is queued; runtime execution is not enabled."
      });
    }));
    router.post("/services/:serviceId/deployments", run(async (req, res) => {
      const idempotencyKey = req.get("Idempotency-Key") || req.body?.idempotencyKey;
      const deployment = await store.createDeployment(req.user.id, req.params.serviceId, idempotencyKey, req.body?.sourceRevision ?? null);
      return res.status(deployment.idempotentReplay ? 200 : 202).json({
        success: true, deployment,
        queued: true, executionStarted: false, sourceCheckoutStarted: false, buildStarted: false, provisioningStarted: false,
        message: "Deployment request is durably queued; native execution is not enabled."
      });
    }));
    router.get("/services/:serviceId/deployments", run(async (req, res) => {
      const deployments = await store.listDeployments(req.user.id, req.params.serviceId);
      return res.json({ success: true, deployments });
    }));
    router.get("/deployments/:deploymentId", run(async (req, res) => {
      const deployment = await store.getDeployment(req.user.id, req.params.deploymentId);
      if (!deployment) return res.status(404).json({ success: false, code: "N_RP_DEPLOYMENT_NOT_FOUND" });
      return res.json({ success: true, deployment });
    }));
    router.get("/deployments/:deploymentId/events", run(async (req, res) => {
      const deployment = await store.getDeployment(req.user.id, req.params.deploymentId);
      if (!deployment) return res.status(404).json({ success: false, code: "N_RP_DEPLOYMENT_NOT_FOUND" });
      const events = await store.listDeploymentEvents(req.user.id, req.params.deploymentId);
      return res.json({ success: true, events });
    }));
    router.post("/deployments/:deploymentId/cancel", run(async (req, res) => {
      const deployment = await store.getDeployment(req.user.id, req.params.deploymentId);
      if (!deployment) return res.status(404).json({ success: false, code: "N_RP_DEPLOYMENT_NOT_FOUND" });
      if (!["queued", "building", "built"].includes(deployment.status)) {
        return res.status(409).json({ success: false, code: "N_RP_DEPLOYMENT_NOT_CANCELLABLE", error: "Only queued, building or built deployments can be cancelled." });
      }
      let cancelled;
      if (deployment.status === "queued" || deployment.status === "building") {
        const build = await store.cancelBuildRequest(req.user.id, deployment.id, "user_requested");
        if (!build) return res.status(404).json({ success: false, code: "N_RP_BUILD_NOT_FOUND" });
        cancelled = await store.getDeployment(req.user.id, deployment.id);
      } else {
        cancelled = await store.transitionDeployment(deployment.id, "built", "cancelled", { reason: "user_requested" });
      }
      return res.json({ success: true, deployment: cancelled, cancelled: true, executionStopped: false });
    }));
    router.get("/builds/queue", run(async (_req, res) => res.json({ success: true, builds: await store.listQueuedBuilds(50), executionEnabled: false })));
    router.get("/deployments/:deploymentId/build", run(async (req, res) => {
      const deployment = await store.getDeployment(req.user.id, req.params.deploymentId);
      if (!deployment) return res.status(404).json({ success: false, code: "N_RP_DEPLOYMENT_NOT_FOUND" });
      const build = await store.getBuild(req.user.id, req.params.deploymentId);
      if (!build) return res.status(404).json({ success: false, code: "N_RP_BUILD_NOT_FOUND" });
      return res.json({ success: true, build, executionStarted: false });
    }));
    router.get("/deployments/:deploymentId/build/events", run(async (req, res) => {
      const deployment = await store.getDeployment(req.user.id, req.params.deploymentId);
      if (!deployment) return res.status(404).json({ success: false, code: "N_RP_DEPLOYMENT_NOT_FOUND" });
      const events = await store.listBuildEvents(req.user.id, req.params.deploymentId);
      return res.json({ success: true, events });
    }));
    router.get("/deployments/:deploymentId/release", run(async (req, res) => {
      const deployment = await store.getDeployment(req.user.id, req.params.deploymentId);
      if (!deployment) return res.status(404).json({ success: false, code: "N_RP_DEPLOYMENT_NOT_FOUND" });
      const release = await store.getRelease(req.user.id, req.params.deploymentId);
      if (!release) return res.status(404).json({ success: false, code: "N_RP_RELEASE_NOT_FOUND" });
      return res.json({ success: true, release, executionStarted: false, runtimeProvisioningStarted: false });
    }));
    router.get("/deployments/:deploymentId/release/events", run(async (req, res) => {
      const deployment = await store.getDeployment(req.user.id, req.params.deploymentId);
      if (!deployment) return res.status(404).json({ success: false, code: "N_RP_DEPLOYMENT_NOT_FOUND" });
      const events = await store.listReleaseEvents(req.user.id, req.params.deploymentId);
      return res.json({ success: true, events });
    }));
  }
  return router;
}

module.exports = { createNativeNRenderingPowerRouter };