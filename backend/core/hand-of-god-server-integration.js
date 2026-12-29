"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const { createPostgresStateRepository } = require("./hand-of-god-postgres-state-repository");
const { createDurableDepartmentRegistry } = require("./hand-of-god-durable-department-registry");
const { createDurableCollaborationService } = require("./hand-of-god-durable-collaboration-service");
const { createTaskActivationConsentAdapter } = require("./hand-of-god-task-consent-adapter");
const { createPostgresConsentRepository } = require("./hand-of-god-postgres-consent-repository");
const { createPostgresAgentIdentityRepository } = require("./hand-of-god-postgres-agent-identity-repository");
const { createPostgresExecutionEvidenceRepository } = require("./hand-of-god-postgres-execution-evidence-repository");
const { createPostgresVerifierRegistry } = require("./hand-of-god-postgres-verifier-registry");
const { createSandboxWorkerAdapter } = require("./hand-of-god-sandbox-worker-adapter");
const { createSandboxOrchestrator } = require("../capabilities/sandbox-orchestrator");
const { createManifestSandboxPlanner } = require("./hand-of-god-manifest-sandbox-planner");
const { createDurableWorkforceWorkerAdapter } = require("./hand-of-god-durable-workforce-worker-adapter");
const { createTaskExecutionCoordinator } = require("./hand-of-god-task-execution-coordinator");
const { createIndependentVerifierPolicy } = require("./hand-of-god-independent-verifier-policy");
const { createDurableParallelPlan } = require("./hand-of-god-durable-parallel-plan");
const OWNER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function findPlanConsentGrant(grants, input = {}) {
  const workerId = typeof input.workerId === "string" ? input.workerId.trim() : "";
  const planId = typeof input.planId === "string" ? input.planId.trim() : "";
  const partId = typeof input.partId === "string" ? input.partId.trim() : "";
  const scope = typeof input.scope === "string" ? input.scope.trim() : "selected_project";
  if (!workerId || !planId || !partId || !scope) return null;
  if (!Array.isArray(grants)) return null;
  return grants.find(item => item && item.state === "active" &&
    item.requester_id === workerId &&
    item.resource === planId &&
    Array.isArray(item.actions) && item.actions.includes("run_authorized_test") &&
    Array.isArray(item.scopes) && item.scopes.includes(scope) &&
    Array.isArray(item.target_ids) && item.target_ids.includes(partId)) || null;
}

function createHandOfGodServerIntegration(options = {}) {
  const { pool } = options;
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool is required");
  }
  const stateRepository = createPostgresStateRepository(pool);
  const sandboxOrchestrator = options.sandboxOrchestrator || createSandboxOrchestrator({
    env: options.sandboxEnv || process.env,
    isolatedRunner: options.runSandboxCommand,
    maxConcurrentJobs: options.sandboxMaxConcurrentJobs,
    maxQueuedJobs: options.sandboxMaxQueuedJobs
  });
  if (!sandboxOrchestrator || typeof sandboxOrchestrator.run !== "function" || typeof sandboxOrchestrator.status !== "function") {
    throw new TypeError("A trusted sandbox orchestrator with run() and status() is required");
  }
  if (options.prepareSandboxJob && options.sandboxTemplateResolver) {
    throw new TypeError("Configure either prepareSandboxJob or sandboxTemplateResolver, not both");
  }
  const trustedPrepareSandboxJob = typeof options.prepareSandboxJob === "function"
    ? options.prepareSandboxJob
    : typeof options.sandboxTemplateResolver === "function"
      ? createManifestSandboxPlanner({ resolveTemplate: options.sandboxTemplateResolver })
      : null;
  const configuredOwnerId = typeof options.ownerUserId === "string" ? options.ownerUserId.trim() : "";
  const rawOwnerDbUserId = typeof options.ownerDbUserId === "string"
    ? options.ownerDbUserId.trim()
    : "";
  const configuredOwnerDbUserId = /^[0-9]{1,10}$/.test(rawOwnerDbUserId) &&
    Number(rawOwnerDbUserId) >= 1 && Number(rawOwnerDbUserId) <= 2147483647
    ? rawOwnerDbUserId
    : "";
  const ownerDbMappingInvalid = Boolean(rawOwnerDbUserId && !configuredOwnerDbUserId);
  const configuredOwnerEmail = typeof options.ownerUserEmail === "string"
    ? options.ownerUserEmail.trim().toLowerCase()
    : "";
  if (configuredOwnerId && !OWNER_ID.test(configuredOwnerId)) {
    throw new TypeError("HAND_OF_GOD_OWNER_USER_ID must be a valid external owner identity");
  }
  if (configuredOwnerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configuredOwnerEmail)) {
    throw new TypeError("HAND_OF_GOD_OWNER_EMAIL must be a valid email address");
  }
  let resolvedOwnerId = null;
  const actorContext = new AsyncLocalStorage();
  let sandboxProbePromise = null;
  let lastSandboxProbeAt = 0;
  let consentRepository = null;
  let agentIdentityRepository = null;
  let executionEvidenceRepository = null;
  let verifierRegistry = null;
  let independentVerifierPolicy = null;
  let departmentRegistry = null;
  let collaborationService = null;
  let authorizeDepartmentProposal = null;
  let initialized = false;
  let ownerConfigured = false;
  let ownerVerified = false;
  let initializationError = null;
  let sandboxRunnerStatus = Object.freeze({
    configured:false, healthEndpointReachable:false,
    backendExecutionEnabled:false, runnerExecutionEnabled:false, executionEnabled:false,
    ready:false, controlPlaneReady:false, executionVerified:false,
    reason:"not_probed"
  });

  function actorIdProvider() {
    return actorContext.getStore()?.actorId || null;
  }

  async function refreshSandboxRunnerStatus({ force = false } = {}) {
    if (typeof options.probeSandboxRunner !== "function") return sandboxRunnerStatus;
    const now = Date.now();
    if (!force && now - lastSandboxProbeAt < 15000) return sandboxRunnerStatus;
    if (sandboxProbePromise) return sandboxProbePromise;
    lastSandboxProbeAt = now;
    sandboxProbePromise = (async () => {
      try {
        const probe = await options.probeSandboxRunner();
        sandboxRunnerStatus = Object.freeze({
          configured:probe?.configured === true,
          healthEndpointReachable:probe?.healthEndpointReachable === true,
          backendExecutionEnabled:probe?.backendExecutionEnabled === true,
          runnerExecutionEnabled:probe?.runnerExecutionEnabled === true,
          executionEnabled:probe?.executionEnabled === true,
          ready:probe?.ready === true,
          controlPlaneReady:probe?.controlPlaneReady === true,
          executionVerified:probe?.executionVerified === true,
          reason:probe?.ready === true ? null :
            String(probe?.reason || (probe?.configured === true ? "runner_not_ready" : "runner_not_configured")).slice(0, 300)
        });
      } catch {
        sandboxRunnerStatus = Object.freeze({
          configured:false, healthEndpointReachable:false,
          backendExecutionEnabled:false, runnerExecutionEnabled:false, executionEnabled:false,
          ready:false, controlPlaneReady:false, executionVerified:false,
          reason:"probe_failed"
        });
      }
      return sandboxRunnerStatus;
    })();
    try {
      return await sandboxProbePromise;
    } finally {
      sandboxProbePromise = null;
    }
  }

  async function initialize() {
    try {
      await stateRepository.ensureSchema();
      ownerConfigured = Boolean(configuredOwnerId || configuredOwnerDbUserId || configuredOwnerEmail);
      if (ownerConfigured && (configuredOwnerDbUserId || configuredOwnerEmail)) {
        const result = configuredOwnerDbUserId
          ? await pool.query("SELECT id FROM users WHERE id=$1 LIMIT 1", [Number(configuredOwnerDbUserId)])
          : await pool.query("SELECT id FROM users WHERE LOWER(email)=LOWER($1) LIMIT 1", [configuredOwnerEmail]);
        ownerVerified = Boolean(result.rows && result.rows.length === 1);
        if (ownerVerified) resolvedOwnerId = String(result.rows[0].id);
        if (ownerVerified) {
          consentRepository = createPostgresConsentRepository(pool, {
            ownerId: String(result.rows[0].id)
          });
          await consentRepository.ensureSchema();
          agentIdentityRepository = createPostgresAgentIdentityRepository(pool, { ownerId:String(result.rows[0].id) });
          await agentIdentityRepository.ensureSchema();
          executionEvidenceRepository = createPostgresExecutionEvidenceRepository(pool);
          await executionEvidenceRepository.ensureSchema();
          verifierRegistry = createPostgresVerifierRegistry(pool, { ownerId:String(result.rows[0].id) });
          await verifierRegistry.ensureSchema();
          independentVerifierPolicy = createIndependentVerifierPolicy({
            identityRepository:agentIdentityRepository,
            isRegistryAuthorized:options.isIndependentVerifier ||
              (details => verifierRegistry.isAuthorizedVerifier(details))
          });
          authorizeDepartmentProposal = createTaskActivationConsentAdapter({
            consentRepository,
            resource: "hand_of_god_proposal"
          });
          departmentRegistry = createDurableDepartmentRegistry({
            repository: stateRepository,
            aggregateId: "hand-of-god-departments",
            actorIdProvider
          });
          await actorContext.run({ actorId: resolvedOwnerId }, () => departmentRegistry.initialize());
          collaborationService = createDurableCollaborationService({
            repository: stateRepository,
            workforceId: "hand-of-god-workforce",
            collaborationId: "hand-of-god-collaboration",
            ownerActorId: resolvedOwnerId,
            actorIdProvider,
            authorizeActivation: createTaskActivationConsentAdapter({ consentRepository }),
            verifyCompletion: options.verifyCompletion || (input => executionEvidenceRepository.verifyTaskEvidence({
              taskId:input.taskId, assigneeId:input.assigneeId, taskCreatorId:input.taskCreatorId,
              partId:input.submittedEvidencePartId, grantId:input.submittedEvidenceGrantId,
              verifierId:input.actorId, evidenceRef:input.submittedEvidenceRef,
              isIndependentVerifier:details => independentVerifierPolicy.isAuthorizedVerifier(details)
            })),
            resolveWorkerAgentId: principalId => agentIdentityRepository.resolveAgentId(principalId)
          });
          await actorContext.run({ actorId: resolvedOwnerId }, () => collaborationService.initialize());
        } else {
          console.warn("[HAND_OF_GOD] Configured owner user ID was not found; consent repository remains disabled.");
        }
      }
      await refreshSandboxRunnerStatus({ force: true });
      initialized = true;
      initializationError = null;
      return getStatus();
    } catch (error) {
      initialized = false;
      initializationError = String(error?.message || error).slice(0, 240);
      throw error;
    }
  }

  function getStatus() {
    return Object.freeze({
      initialized,
      stateRepository: initialized ? "ready" : "not_ready",
      consentRepository: consentRepository ? "ready" : "disabled",
      ownerConfigured,
      ownerVerified,
      runtimePersistence: collaborationService && departmentRegistry ? "ready" : "disabled",
      runtimeSerializers: collaborationService && departmentRegistry ? "ready" : "not_connected",
      taskConsentAdapter: consentRepository ? "ready" : "disabled",
      workerIdentityRepository: agentIdentityRepository ? "ready" : "disabled",
      executionEvidenceRepository: executionEvidenceRepository ? "ready" : "disabled",
      verifierRegistry: verifierRegistry ? "ready" : "disabled",
      sandboxWorkerAdapter: typeof trustedPrepareSandboxJob === "function" ? "planner_ready_runner_unverified" : "disabled",
      sandboxRunner: sandboxRunnerStatus.ready ? "verified" :
        sandboxRunnerStatus.reason === "not_probed" ? "not_probed" : "not_ready",
      sandboxRunnerDiagnostics: sandboxRunnerStatus,
      sandboxOrchestrator: sandboxOrchestrator.status(),
      parallelPlanPersistence: initialized && ownerVerified && stateRepository ? "ready" : "disabled",
      parallelTaskCoordinator: Boolean(consentRepository && verifierRegistry &&
        executionEvidenceRepository && collaborationService &&
        typeof trustedPrepareSandboxJob === "function" &&
        typeof options.resolveIndependentVerifierPrincipalId === "function" &&
        typeof options.reviewSandboxResult === "function") ? "configured_execution_disabled" : "disabled",
      independentCompletionVerifier: typeof options.verifyCompletion === "function" ? "custom_ready" : verifierRegistry ? "owner_managed_registry" : "disabled",
      reviewerSessionResolver: typeof options.resolveIndependentVerifierPrincipalId === "function" ? "configured" : "disabled",
      independentOutputReview: typeof options.reviewSandboxResult === "function" ? "configured" : "disabled",
      reviewerEvidenceApi: ownerVerified && collaborationService && executionEvidenceRepository && independentVerifierPolicy ? "configured" : "disabled",
      consentApprovalApi: options.apiMounted === true ? "mounted" : "not_mounted",
      executionEnabled: false,
      error: initializationError
    });
  }

  function getRepositories() {
    if (!initialized) throw new Error("HAND OF GOD persistence is not initialized");
    return Object.freeze({
      stateRepository,
      consentRepository,
      agentIdentityRepository,
      executionEvidenceRepository,
      verifierRegistry
    });
  }

  function runWithActor(actorId, callback) {
    if (typeof callback !== "function") throw new TypeError("callback is required");
    const value = typeof actorId === "string" ? actorId.trim() : "";
    if (!OWNER_ID.test(value)) throw new TypeError("Authenticated actor ID is invalid");
    return actorContext.run({ actorId: value }, callback);
  }

  function getRuntimeServices() {
    if (!initialized) throw new Error("HAND OF GOD persistence is not initialized");
    const planPersistenceReady = Boolean(ownerVerified && stateRepository);
    const sandboxReady = Boolean(executionEvidenceRepository &&
      typeof trustedPrepareSandboxJob === "function");
    const coordinatorReady = Boolean(
      sandboxReady && consentRepository && verifierRegistry && collaborationService &&
      typeof options.resolveIndependentVerifierPrincipalId === "function" &&
      typeof options.reviewSandboxResult === "function"
    );
    async function createParallelPlan(input = {}) {
      if (!planPersistenceReady) throw new Error("Verified owner identity and durable plan storage are required");
      const actorId = actorIdProvider();
      if (actorId !== resolvedOwnerId) throw new Error("Only the authenticated platform owner may create parallel plans");
      const planId = typeof input.planId === "string" ? input.planId.trim() : "";
      const plan = createDurableParallelPlan({
        repository:stateRepository,
        planId,
        actorIdProvider,
        maxConcurrency:32,
        maxParts:256
      });
      await plan.initialize();
      return plan.createPlan({ ...input, createdBy:resolvedOwnerId });
    }
    async function getParallelPlanStatus(planId) {
      if (!planPersistenceReady) throw new Error("Verified owner identity and durable plan storage are required");
      const actorId = actorIdProvider();
      if (actorId !== resolvedOwnerId) throw new Error("Only the authenticated platform owner may read parallel plans");
      const plan = createDurableParallelPlan({
        repository:stateRepository,
        planId,
        actorIdProvider,
        maxConcurrency:32,
        maxParts:256
      });
      await plan.initialize();
      const [snapshot,audit] = await Promise.all([
        plan.getSnapshot(planId),
        plan.getAuditLog(planId)
      ]);
      return { snapshot, audit };
    }
    async function getTaskReviewEvidence(input = {}) {
      if (!ownerVerified || !collaborationService || !executionEvidenceRepository || !independentVerifierPolicy) {
        throw new Error("Authenticated review evidence services are not configured");
      }
      const reviewerId = actorIdProvider();
      if (!reviewerId) throw new Error("An authenticated reviewer session is required");
      const taskId = typeof input.taskId === "string" ? input.taskId.trim() : "";
      const evidenceRef = typeof input.evidenceRef === "string" ? input.evidenceRef.trim() : "";
      if (!taskId || !evidenceRef) throw new TypeError("taskId and evidenceRef are required");
      const task = await collaborationService.getTask(taskId);
      if (!task || task.state !== "review" || !task.assigneeId || !task.createdBy) {
        throw new Error("Task must be assigned and in review state before evidence can be inspected");
      }
      const authorized = await independentVerifierPolicy.isAuthorizedVerifier({
        verifierId:reviewerId,taskId,assigneeId:task.assigneeId,taskCreatorId:task.createdBy
      });
      if (!authorized) throw new Error("An authenticated independent registered reviewer is required");
      const review = await executionEvidenceRepository.getReviewPackage(evidenceRef);
      if (review.taskId !== taskId || review.workerId !== task.assigneeId) {
        throw new Error("Evidence does not belong to this task and its assigned worker");
      }
      await executionEvidenceRepository.recordReviewAccess({ taskId,reviewerId,evidenceRef });
      return Object.freeze({ taskId,taskTitle:task.title,assigneeId:task.assigneeId,reviewerId,evidence:review });
    }
    async function executeParallelPlan(planId, workerIds, taskId) {
      if (!coordinatorReady) throw new Error("Trusted sandbox planner, consent and independent verifier services are required");
      const actorId = actorIdProvider();
      if (actorId !== resolvedOwnerId) throw new Error("Only the authenticated platform owner may dispatch parallel plans");
      const plan = createDurableParallelPlan({
        repository:stateRepository,
        planId,
        actorIdProvider,
        maxConcurrency:32,
        maxParts:256
      });
      await plan.initialize();
      const requestedTaskId = typeof taskId === "string" ? taskId.trim() : "";
      if (!requestedTaskId) throw new TypeError("An exact collaboration task ID is required before dispatch");
      const collaborationTask = await collaborationService.getTask(requestedTaskId);
      if (!collaborationTask || collaborationTask.state !== "active" || !collaborationTask.createdBy) {
        throw new Error("The collaboration task must exist, be owner-approved and active before parallel dispatch");
      }
      const sandboxWorker = createSandboxWorkerAdapter({
        prepareSandboxJob:trustedPrepareSandboxJob,
        runCommand:options.runSandboxCommand,
        sandboxOrchestrator,
        evidenceRepository:executionEvidenceRepository
      });
      const workforceWorker = createDurableWorkforceWorkerAdapter({
        collaborationService,
        workerAdapter:sandboxWorker
      });
      const grantIdForPart = async (part, workerId, requestedPlanId) => {
        const grants = await consentRepository.listGrants();
        const grant = findPlanConsentGrant(grants, {
          workerId, planId:requestedPlanId, partId:part.partId, scope:"selected_project"
        });
        if (!grant) throw new Error("No exact owner-consent grant exists for this worker and plan part");
        return grant.grant_id;
      };
      const workerForPart = async (part, candidateWorkerIds, _planId, assignments = []) => {
        const agents = await collaborationService.listAgents();
        const byId = new Map(agents.map(agent => [agent.agentId, agent]));
        const waveReservations = new Map();
        for (const assignment of assignments) {
          waveReservations.set(assignment.workerId, (waveReservations.get(assignment.workerId) || 0) + 1);
        }
        for (const workerId of candidateWorkerIds) {
          const agent = byId.get(workerId);
          if (!agent || agent.departmentId !== part.departmentId) continue;
          if (!Array.isArray(agent.capabilities) ||
              !part.requiredCapabilities.every(capability => agent.capabilities.includes(capability))) continue;
          if (!["available","assigned","busy"].includes(agent.state)) continue;
          const provisional = waveReservations.get(workerId) || 0;
          if (agent.activeAssignments + provisional >= agent.capacity) continue;
          return workerId;
        }
        throw new Error("No available registered specialist matches department, capabilities and capacity for part " + part.partId);
      };
      const coordinator = createTaskExecutionCoordinator({
        runtime:plan,
        consentRepository,
        workerAdapter:workforceWorker,
        evidenceRepository:executionEvidenceRepository,
        verifierRegistry:{isAuthorizedVerifier:details=>independentVerifierPolicy.isAuthorizedVerifier(details)},
        grantIdForPart,
        workerForPart,
        getOwnerActorId:()=>resolvedOwnerId,
        getVerifierPrincipalId:context=>options.resolveIndependentVerifierPrincipalId(context),
        reviewSandboxResult:input=>options.reviewSandboxResult(input),
        getTaskCreatorPrincipalId:async requestedTaskId=>{
          const task=await collaborationService.getTask(requestedTaskId);
          if(!task)throw new Error("Collaboration task does not exist");
          if(task.state!=="active")throw new Error("Collaboration task must be owner-approved and active before parallel dispatch");
          if(!task.createdBy)throw new Error("Collaboration task creator identity is missing");
          return task.createdBy;
        }
      });
      return coordinator.runPlan(planId,workerIds,taskId);
    }
    return Object.freeze({
      departmentRegistry, collaborationService, authorizeDepartmentProposal,
      verifyProposalCompletion: options.verifyProposalCompletion,
      createSandboxWorkerAdapter: sandboxReady
        ? () => createSandboxWorkerAdapter({
            prepareSandboxJob:trustedPrepareSandboxJob,
            runCommand:options.runSandboxCommand,
            sandboxOrchestrator,
            evidenceRepository:executionEvidenceRepository
          })
        : null,
      getTaskReviewEvidence: ownerVerified && collaborationService && executionEvidenceRepository && independentVerifierPolicy ? getTaskReviewEvidence : null,
      createParallelPlan: planPersistenceReady ? createParallelPlan : null,
      getParallelPlanStatus: planPersistenceReady ? getParallelPlanStatus : null,
      executeParallelPlan: coordinatorReady ? executeParallelPlan : null
    });
  }

  function getOwnerUserId() {
    return initialized && ownerVerified ? resolvedOwnerId : null;
  }

  return Object.freeze({ initialize, getStatus, getRepositories, getRuntimeServices, getOwnerUserId, runWithActor, refreshSandboxRunnerStatus });
}

module.exports = { createHandOfGodServerIntegration, findPlanConsentGrant };
