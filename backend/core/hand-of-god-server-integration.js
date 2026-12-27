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
const { createWorkforceWorkerAdapter } = require("./hand-of-god-workforce-worker-adapter");
const { createTaskExecutionCoordinator } = require("./hand-of-god-task-execution-coordinator");
const OWNER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function createHandOfGodServerIntegration(options = {}) {
  const { pool } = options;
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool is required");
  }
  const stateRepository = createPostgresStateRepository(pool);
  const configuredOwnerId = typeof options.ownerUserId === "string" ? options.ownerUserId.trim() : "";
  if (configuredOwnerId && !OWNER_ID.test(configuredOwnerId)) {
    throw new TypeError("HAND_OF_GOD_OWNER_USER_ID must be a valid user ID");
  }
  const actorContext = new AsyncLocalStorage();
  let consentRepository = null;
  let agentIdentityRepository = null;
  let executionEvidenceRepository = null;
  let verifierRegistry = null;
  let departmentRegistry = null;
  let collaborationService = null;
  let authorizeDepartmentProposal = null;
  let initialized = false;
  let ownerConfigured = false;
  let ownerVerified = false;
  let initializationError = null;

  function actorIdProvider() {
    return actorContext.getStore()?.actorId || configuredOwnerId || null;
  }

  async function initialize() {
    try {
      await stateRepository.ensureSchema();
      ownerConfigured = Boolean(configuredOwnerId);
      if (ownerConfigured) {
        const result = await pool.query(
          "SELECT id FROM users WHERE id=$1 LIMIT 1",
          [configuredOwnerId]
        );
        ownerVerified = Boolean(result.rows && result.rows.length === 1);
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
          authorizeDepartmentProposal = createTaskActivationConsentAdapter({
            consentRepository,
            resource: "hand_of_god_proposal"
          });
          departmentRegistry = createDurableDepartmentRegistry({
            repository: stateRepository,
            aggregateId: "hand-of-god-departments",
            actorIdProvider
          });
          await departmentRegistry.initialize();
          collaborationService = createDurableCollaborationService({
            repository: stateRepository,
            workforceId: "hand-of-god-workforce",
            collaborationId: "hand-of-god-collaboration",
            ownerActorId: configuredOwnerId,
            actorIdProvider,
            authorizeActivation: createTaskActivationConsentAdapter({ consentRepository }),
            verifyCompletion: options.verifyCompletion || (input => executionEvidenceRepository.verifyTaskEvidence({
              taskId:input.taskId, assigneeId:input.assigneeId, taskCreatorId:input.taskCreatorId,
              verifierId:input.actorId, evidenceRef:input.submittedEvidenceRef,
              isIndependentVerifier:options.isIndependentVerifier || (details => verifierRegistry.isAuthorizedVerifier(details))
            })),
            resolveWorkerAgentId: principalId => agentIdentityRepository.resolveAgentId(principalId)
          });
          await collaborationService.initialize();
        } else {
          console.warn("[HAND_OF_GOD] Configured owner user ID was not found; consent repository remains disabled.");
        }
      }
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
      sandboxWorkerAdapter: typeof options.prepareSandboxJob === "function" ? "ready" : "disabled",
      parallelTaskCoordinator: Boolean(consentRepository && verifierRegistry &&
        executionEvidenceRepository && options.parallelPlanRuntime && options.workforceRegistry &&
        typeof options.prepareSandboxJob === "function" &&
        typeof options.grantIdForPart === "function" &&
        typeof options.getTaskCreatorPrincipalId === "function") ? "ready" : "disabled",
      independentCompletionVerifier: typeof options.verifyCompletion === "function" ? "custom_ready" : verifierRegistry ? "owner_managed_registry" : "disabled",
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
    const sandboxReady = Boolean(executionEvidenceRepository &&
      typeof options.prepareSandboxJob === "function");
    const coordinatorReady = Boolean(
      sandboxReady && consentRepository && verifierRegistry &&
      options.parallelPlanRuntime &&
      options.workforceRegistry &&
      typeof options.grantIdForPart === "function" &&
      typeof options.getTaskCreatorPrincipalId === "function"
    );
    function createTaskExecutionCoordinatorService() {
      if (!coordinatorReady) throw new Error("Trusted parallel plan, workforce, sandbox planner, consent and task identity adapters are required");
      const sandboxWorker = createSandboxWorkerAdapter({
        prepareSandboxJob:options.prepareSandboxJob,
        runCommand:options.runSandboxCommand,
        evidenceRepository:executionEvidenceRepository
      });
      const workforceWorker = createWorkforceWorkerAdapter({
        workforceRegistry:options.workforceRegistry,
        workerAdapter:sandboxWorker
      });
      return createTaskExecutionCoordinator({
        runtime:options.parallelPlanRuntime,
        consentRepository,
        workerAdapter:workforceWorker,
        evidenceRepository:executionEvidenceRepository,
        verifierRegistry,
        grantIdForPart:options.grantIdForPart,
        getOwnerActorId:()=>configuredOwnerId,
        getVerifierPrincipalId:()=>actorContext.getStore()?.actorId || null,
        getTaskCreatorPrincipalId:options.getTaskCreatorPrincipalId
      });
    }
    return Object.freeze({
      departmentRegistry, collaborationService, authorizeDepartmentProposal,
      verifyProposalCompletion: options.verifyProposalCompletion,
      createSandboxWorkerAdapter: sandboxReady
        ? () => createSandboxWorkerAdapter({
            prepareSandboxJob:options.prepareSandboxJob,
            runCommand:options.runSandboxCommand,
            evidenceRepository:executionEvidenceRepository
          })
        : null,
      taskExecutionCoordinator: coordinatorReady ? createTaskExecutionCoordinatorService : null
    });
  }

  function getOwnerUserId() {
    return initialized && ownerVerified ? configuredOwnerId : null;
  }

  return Object.freeze({ initialize, getStatus, getRepositories, getRuntimeServices, getOwnerUserId, runWithActor });
}

module.exports = { createHandOfGodServerIntegration };
