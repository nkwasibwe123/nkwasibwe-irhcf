"use strict";

function createHandOfGodRouter(options = {}) {
  const express = options.express || require("express");
  const integration = options.integration;
  const authenticateToken = options.authenticateToken;
  if (!integration || typeof integration.getRuntimeServices !== "function" ||
      typeof integration.runWithActor !== "function") throw new TypeError("HAND OF GOD server integration is required");
  if (typeof authenticateToken !== "function") throw new TypeError("Authentication middleware is required");
  const router = express.Router();

  function actorId(req) {
    const value = req.user?.id;
    if (typeof value === "string") return value;
    return Number.isSafeInteger(value) && value > 0 ? String(value) : "";
  }
  function ownerOnly(req, res, next) {
    const ownerId = integration.getOwnerUserId();
    if (!ownerId) return res.status(503).json({ success:false, error:"HAND OF GOD owner identity is not configured", code:"OWNER_NOT_CONFIGURED" });
    if (actorId(req) !== ownerId) return res.status(403).json({ success:false, error:"Platform owner authorization required", code:"OWNER_REQUIRED" });
    return next();
  }
  function asyncRoute(handler) {
    return (req,res,next) => Promise.resolve(handler(req,res,next)).catch(error => {
      const message = String(error?.message || "HAND OF GOD request failed").slice(0,300);
      const status = error instanceof TypeError || error instanceof RangeError ? 400 :
        /Only the authenticated platform owner|Only the assigned worker|Only the owner|Owner consent|independent verification|assigned worker|No active worker identity/.test(message) ? 403 :
        error?.code === "STATE_REVISION_CONFLICT" ? 409 :
        /not initialized|not configured|not mounted|not available/.test(message) ? 503 : 409;
      return res.status(status).json({ success:false, error:message, code:error?.code || "HAND_OF_GOD_REQUEST_FAILED" });
    });
  }
  function services() {
    const result = integration.getRuntimeServices();
    if (!result.collaborationService || !result.departmentRegistry) throw new Error("HAND OF GOD runtime services are not configured");
    return result;
  }
  function consentRepository() {
    const result = integration.getRepositories();
    if (!result.consentRepository) throw new Error("HAND OF GOD owner consent repository is not configured");
    return result.consentRepository;
  }
  function agentIdentityRepository() {
    const result = integration.getRepositories();
    if (!result.agentIdentityRepository) throw new Error("HAND OF GOD worker identity repository is not configured");
    return result.agentIdentityRepository;
  }
  function verifierRegistry() {
    const result = integration.getRepositories();
    if (!result.verifierRegistry) throw new Error("HAND OF GOD independent verifier registry is not configured");
    return result.verifierRegistry;
  }

  router.use(authenticateToken);
  router.use((req,res,next) => {
    try {
      return integration.runWithActor(actorId(req), next);
    } catch {
      return res.status(401).json({ success:false, error:"Authenticated actor identity is missing", code:"AUTHENTICATED_ACTOR_REQUIRED" });
    }
  });

  router.get("/me", asyncRoute(async (req,res) => {
    const current = integration.getStatus();
    const principalId = actorId(req);
    const configuredOwnerId = integration.getOwnerUserId();
    return res.json({
      success:true,
      principalId,
      ownerConfigured:current.ownerConfigured === true,
      ownerVerified:current.ownerVerified === true,
      currentUserIsOwner:Boolean(configuredOwnerId && configuredOwnerId === principalId)
    });
  }));

  router.get("/status", asyncRoute(async (_req,res) => {
    if (typeof integration.refreshSandboxRunnerStatus === "function") {
      await integration.refreshSandboxRunnerStatus();
    }
    const current = integration.getStatus();
    let collaboration = null;
    if (current.runtimePersistence === "ready") collaboration = await services().collaborationService.getStatus();
    return res.json({ success:true, handOfGod:{ ...current, collaboration } });
  }));

  router.get("/departments/proposals", asyncRoute(async (req,res) => {
    const { departmentRegistry } = services();
    const proposals = await departmentRegistry.listProposals({
      departmentId: typeof req.query.departmentId === "string" ? req.query.departmentId : undefined,
      state: typeof req.query.state === "string" ? req.query.state : undefined
    });
    return res.json({ success:true, proposals });
  }));

  router.post("/departments/proposals", ownerOnly, asyncRoute(async (req,res) => {
    const { departmentRegistry } = services();
    const proposal = await departmentRegistry.createProposal({
      ...(req.body || {}),
      requestedBy: actorId(req)
    });
    return res.status(201).json({ success:true, proposal });
  }));

  router.post("/departments/proposals/:proposalId/transition", asyncRoute(async (req,res) => {
    const { departmentRegistry, authorizeDepartmentProposal, verifyProposalCompletion } = services();
    const nextState = req.body?.nextState;
    const evidence = {};
    if (nextState !== "verified" && actorId(req) !== integration.getOwnerUserId()) {
      throw new Error("Only the authenticated platform owner may change department proposal state");
    }
    if (nextState === "in_progress") {
      if (typeof authorizeDepartmentProposal !== "function") throw new Error("Department proposal consent adapter is not configured");
      const approval = await authorizeDepartmentProposal({ actorId:actorId(req), taskId:req.params.proposalId });
      if (!approval?.allowed || !approval.grantId) throw new Error("Owner consent is required for department proposal activation");
      evidence.approved = true;
      evidence.approvalGrantId = approval.grantId;
    }
    if (nextState === "verified") {
      if (typeof verifyProposalCompletion !== "function") throw new Error("Independent department proposal verifier is not configured");
      const currentProposal = await departmentRegistry.getProposal(req.params.proposalId);
      if (!currentProposal) throw new Error("Department proposal not found");
      if (currentProposal.requestedBy === actorId(req)) {
        throw new Error("Proposal creator cannot independently verify their own proposal");
      }
      const verification = await verifyProposalCompletion({
        actorId:actorId(req), proposalId:req.params.proposalId,
        submittedEvidenceRef:req.body?.evidenceRef || null
      });
      if (!verification || verification.verified !== true ||
          verification.verifierId !== actorId(req) || !verification.evidenceRef) {
        throw new Error("Independent department proposal verification is required");
      }
      evidence.verified = true;
      evidence.verifierId = verification.verifierId;
      evidence.evidenceRef = verification.evidenceRef;
    }
    const proposal = await departmentRegistry.transition(req.params.proposalId,nextState,evidence);
    return res.json({ success:true, proposal });
  }));

  router.get("/tasks", asyncRoute(async (req,res) => {
    const { collaborationService } = services();
    const tasks = await collaborationService.listTasks({
      departmentId: typeof req.query.departmentId === "string" ? req.query.departmentId : undefined,
      state: typeof req.query.state === "string" ? req.query.state : undefined,
      assigneeId: typeof req.query.assigneeId === "string" ? req.query.assigneeId : undefined
    });
    return res.json({ success:true, tasks });
  }));

  router.get("/agents", ownerOnly, asyncRoute(async (req,res) => {
    const agents = await services().collaborationService.listAgents({
      departmentId: typeof req.query.departmentId === "string" ? req.query.departmentId : undefined,
      state: typeof req.query.state === "string" ? req.query.state : undefined
    });
    return res.json({ success:true, agents });
  }));

  router.post("/agents", ownerOnly, asyncRoute(async (req,res) => {
    const agent = await services().collaborationService.registerAgent(req.body || {});
    return res.status(201).json({ success:true, agent });
  }));

  router.get("/agents/identities", ownerOnly, asyncRoute(async (_req,res) => {
    const mappings = await agentIdentityRepository().listActive();
    return res.json({ success:true, mappings });
  }));

  router.post("/agents/:agentId/identity", ownerOnly, asyncRoute(async (req,res) => {
    const { collaborationService } = services();
    const agent = (await collaborationService.listAgents()).find(item => item.agentId === req.params.agentId);
    if (!agent) throw new Error("Registered HAND OF GOD agent not found");
    const mapping = await agentIdentityRepository().bind({
      mappingId:req.body?.mappingId,
      principalId:req.body?.principalId,
      agentId:agent.agentId,
      expiresAt:req.body?.expiresAt
    }, actorId(req));
    return res.status(201).json({ success:true, mapping });
  }));

  router.delete("/agents/identities/:principalId", ownerOnly, asyncRoute(async (req,res) => {
    const revoked = await agentIdentityRepository().revoke(
      req.params.principalId, actorId(req), req.body?.reason || "Owner revoked"
    );
    return res.json({ success:true, revoked });
  }));

  router.get("/verifiers", ownerOnly, asyncRoute(async (_req,res) => {
    const verifiers = await verifierRegistry().listActive();
    return res.json({ success:true, verifiers });
  }));

  router.post("/verifiers", ownerOnly, asyncRoute(async (req,res) => {
    const verifier = await verifierRegistry().add(req.body?.principalId, actorId(req));
    return res.status(201).json({ success:true, verifier });
  }));

  router.delete("/verifiers/:principalId", ownerOnly, asyncRoute(async (req,res) => {
    const revoked = await verifierRegistry().revoke(req.params.principalId, actorId(req));
    return res.json({ success:true, revoked });
  }));

  router.post("/tasks", ownerOnly, asyncRoute(async (req,res) => {
    const task = await services().collaborationService.createTask(req.body || {});
    return res.status(201).json({ success:true, task });
  }));

  router.post("/tasks/:taskId/assign", ownerOnly, asyncRoute(async (req,res) => {
    const task = await services().collaborationService.assign(req.params.taskId, req.body?.agentId);
    return res.json({ success:true, task });
  }));

  router.get("/tasks/:taskId/review-evidence", asyncRoute(async (req,res) => {
    const readReviewEvidence = services().getTaskReviewEvidence;
    if (typeof readReviewEvidence !== "function") throw new Error("Authenticated independent evidence review is not configured");
    const evidenceRef = typeof req.query?.evidenceRef === "string" ? req.query.evidenceRef : "";
    const result = await readReviewEvidence({ taskId:req.params.taskId, evidenceRef });
    return res.json({ success:true, review:result });
  }));

  router.post("/tasks/:taskId/transition", asyncRoute(async (req,res) => {
    const task = await services().collaborationService.transition(
      req.params.taskId, req.body?.nextState,
      { evidenceRef: req.body?.evidenceRef, partId:req.body?.evidencePartId, grantId:req.body?.evidenceGrantId }
    );
    return res.json({ success:true, task });
  }));

  router.post("/tasks/:taskId/handoff", ownerOnly, asyncRoute(async (req,res) => {
    const task = await services().collaborationService.handoff(
      req.params.taskId, req.body?.agentId, req.body?.reason
    );
    return res.json({ success:true, task });
  }));

  router.post("/plans", ownerOnly, asyncRoute(async (req,res) => {
    const createPlan = services().createParallelPlan;
    if (typeof createPlan !== "function") {
      throw new Error("HAND OF GOD parallel plan creation is not configured");
    }
    const plan = await createPlan(req.body || {});
    return res.status(201).json({ success:true, plan });
  }));

  router.get("/plans/:planId", ownerOnly, asyncRoute(async (req,res) => {
    const readPlan = services().getParallelPlanStatus;
    if (typeof readPlan !== "function") {
      throw new Error("HAND OF GOD parallel plan persistence is not configured");
    }
    const result = await readPlan(req.params.planId);
    return res.json({ success:true, ...result });
  }));

  router.post("/plans/:planId/execute", ownerOnly, asyncRoute(async (req,res) => {
    const executePlan = services().executeParallelPlan;
    if (typeof executePlan !== "function") {
      throw new Error("HAND OF GOD parallel task execution is not configured");
    }
    const workerIds = req.body?.workerIds;
    const taskId = req.body?.taskId;
    if (!Array.isArray(workerIds) || workerIds.length < 1 || workerIds.length > 256 ||
        workerIds.some(id => typeof id !== "string" || !id.trim())) {
      throw new TypeError("workerIds must contain 1..256 registered agent IDs");
    }
    if (typeof taskId !== "string" || !taskId.trim()) {
      throw new TypeError("An exact collaboration taskId is required");
    }
    const result = await executePlan(req.params.planId, workerIds, taskId);
    return res.json({ success:true, result });
  }));

  router.get("/consent/grants", ownerOnly, asyncRoute(async (_req,res) => {
    const grants = await consentRepository().listGrants();
    return res.json({ success:true, grants });
  }));

  router.post("/consent/grants", ownerOnly, asyncRoute(async (req,res) => {
    const body = req.body || {};
    if (body.ownerApproval !== "APPROVE HAND OF GOD CONSENT") {
      throw new TypeError("Explicit owner confirmation is required to issue a consent grant");
    }
    const { ownerApproval, ...grantInput } = body;
    const grant = await consentRepository().issueGrant(grantInput, actorId(req));
    return res.status(201).json({ success:true, grant });
  }));

  router.get("/consent/grants/:grantId/events", ownerOnly, asyncRoute(async (req,res) => {
    const rawLimit = req.query?.limit;
    const limit = rawLimit === undefined ? 50 :
      typeof rawLimit === "string" && /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError("limit must be an integer between 1 and 100");
    }
    const repository = consentRepository();
    const rawAfterEventId = req.query?.afterEventId;
    const events = rawAfterEventId === undefined
      ? await repository.listRecentEvents(req.params.grantId, limit)
      : await (async () => {
          const afterEventId = typeof rawAfterEventId === "string" && /^\d+$/.test(rawAfterEventId)
            ? Number(rawAfterEventId) : NaN;
          if (!Number.isSafeInteger(afterEventId) || afterEventId < 0) {
            throw new TypeError("afterEventId must be a non-negative integer");
          }
          return repository.listEvents(req.params.grantId, afterEventId, limit);
        })();
    return res.json({ success:true, grantId:req.params.grantId, events, limit });
  }));

  router.delete("/consent/grants/:grantId", ownerOnly, asyncRoute(async (req,res) => {
    const revoked = await consentRepository().revokeGrant(req.params.grantId, actorId(req), req.body?.reason || "Owner revoked");
    return res.json({ success:true, revoked });
  }));

  return router;
}

module.exports = { createHandOfGodRouter };
