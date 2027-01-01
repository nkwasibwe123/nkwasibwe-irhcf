"use strict";

const { randomUUID } = require("node:crypto");
const { createNativeSecretVault } = require("./n-rendering-power-secret-vault");

function createNativeNRenderingPowerStore(pool, options = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new Error("Native N-RP store requires a PostgreSQL pool.");
  }

  function getSecretVault() {
    if (options.secretVault) return options.secretVault;
    if (!process.env.N_RP_SECRET_ENCRYPTION_KEY) {
      throw Object.assign(new Error("Native N-RP secret vault is not configured; secret operations remain disabled."), { status: 503, code: "N_RP_SECRET_VAULT_NOT_CONFIGURED" });
    }
    return createNativeSecretVault(process.env.N_RP_SECRET_ENCRYPTION_KEY);
  }

  async function ensureSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS n_rp_projects (
        id UUID PRIMARY KEY,
        owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(owner_user_id, slug)
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_projects_owner_created
        ON n_rp_projects(owner_user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS n_rp_environments (
        id UUID PRIMARY KEY,
        project_id UUID NOT NULL REFERENCES n_rp_projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (name IN ('production','staging','development') OR name ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(project_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_environments_project
        ON n_rp_environments(project_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_services (
        id UUID PRIMARY KEY,
        environment_id UUID NOT NULL REFERENCES n_rp_environments(id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (name ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?
      CREATE TABLE IF NOT EXISTS n_rp_deployments (
        id UUID PRIMARY KEY,
        service_id UUID NOT NULL REFERENCES n_rp_services(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK (revision > 0),
        idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','building','built','deploying','live','failed','cancelled','superseded','rolled_back')),
        source_revision TEXT,
        artifact_digest TEXT,
        error_code TEXT,
        error_summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(service_id, revision),
        UNIQUE(service_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_deployments_service_created
        ON n_rp_deployments(service_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_n_rp_deployments_queue
        ON n_rp_deployments(status, created_at) WHERE status = 'queued';

      CREATE TABLE IF NOT EXISTS n_rp_deployment_events (
        id BIGSERIAL PRIMARY KEY,
        deployment_id UUID NOT NULL REFERENCES n_rp_deployments(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        event_type TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_deployment_events_deployment
        ON n_rp_deployment_events(deployment_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_builds (
        id UUID PRIMARY KEY,
        deployment_id UUID NOT NULL UNIQUE REFERENCES n_rp_deployments(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','building','succeeded','failed','cancelled')),
        source_revision TEXT,
        spec_snapshot JSONB NOT NULL,
        builder_provider_id TEXT,
        artifact_digest TEXT CHECK (artifact_digest IS NULL OR artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
        artifact_reference TEXT,
        sbom_digest TEXT CHECK (sbom_digest IS NULL OR sbom_digest ~ '^sha256:[a-f0-9]{64}$'),
        provenance JSONB,
        error_code TEXT,
        error_summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_builds_queue
        ON n_rp_builds(status, created_at) WHERE status='queued';

      CREATE TABLE IF NOT EXISTS n_rp_build_events (
        id BIGSERIAL PRIMARY KEY,
        build_id UUID NOT NULL REFERENCES n_rp_builds(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        event_type TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_build_events_build
        ON n_rp_build_events(build_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_releases (
        id UUID PRIMARY KEY,
        deployment_id UUID NOT NULL UNIQUE REFERENCES n_rp_deployments(id) ON DELETE CASCADE,
        service_id UUID NOT NULL REFERENCES n_rp_services(id) ON DELETE CASCADE,
        artifact_digest TEXT NOT NULL CHECK (artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','starting','healthy','unhealthy','failed','stopped','rolled_back')),
        runtime_provider_id TEXT,
        endpoint TEXT,
        health_check_path TEXT,
        health_check_result JSONB,
        error_code TEXT,
        error_summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ready_at TIMESTAMPTZ,
        stopped_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_releases_service_created
        ON n_rp_releases(service_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS n_rp_release_events (
        id BIGSERIAL PRIMARY KEY,
        release_id UUID NOT NULL REFERENCES n_rp_releases(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        event_type TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_release_events_release
        ON n_rp_release_events(release_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_audit_events (
        id BIGSERIAL PRIMARY KEY,
        owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id UUID REFERENCES n_rp_projects(id) ON DELETE SET NULL,
        resource_type TEXT NOT NULL,
        resource_id UUID,
        action TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_audit_owner_created
        ON n_rp_audit_events(owner_user_id, created_at DESC);
    `);
  }

  async function withTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  function ownerId(value) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) throw Object.assign(new Error("Authenticated owner identity is invalid."), { status: 401, code: "N_RP_INVALID_OWNER" });
    return parsed;
  }

  async function createProject(userId, input) {
    const owner = ownerId(userId);
    const slug = String(input?.slug || "").trim().toLowerCase();
    const name = String(input?.name || "").trim();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) || !name || name.length > 120) {
      throw Object.assign(new Error("Project requires a valid slug and a name of 1-120 characters."), { status: 400, code: "N_RP_INVALID_PROJECT" });
    }
    const id = randomUUID();
    return withTransaction(async client => {
      const result = await client.query(
        "INSERT INTO n_rp_projects(id, owner_user_id, slug, name) VALUES($1,$2,$3,$4) RETURNING id, slug, name, created_at",
        [id, owner, slug, name]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action) VALUES($1,$2,'project',$2,'project.created')",
        [owner, id]
      );
      return result.rows[0];
    });
  }

  async function listProjects(userId) {
    const result = await pool.query(
      "SELECT id, slug, name, created_at, updated_at FROM n_rp_projects WHERE owner_user_id=$1 ORDER BY created_at DESC",
      [ownerId(userId)]
    );
    return result.rows;
  }

  async function createEnvironment(userId, projectId, input) {
    const owner = ownerId(userId);
    const name = String(input?.name || "").trim().toLowerCase();
    if (!/^(production|staging|development|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/.test(name)) {
      throw Object.assign(new Error("Environment name is invalid."), { status: 400, code: "N_RP_INVALID_ENVIRONMENT" });
    }
    return withTransaction(async client => {
      const project = await client.query("SELECT id FROM n_rp_projects WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [projectId, owner]);
      if (!project.rowCount) throw Object.assign(new Error("Project not found."), { status: 404, code: "N_RP_PROJECT_NOT_FOUND" });
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_environments(id, project_id, name) VALUES($1,$2,$3) RETURNING id, project_id, name, created_at",
        [id, projectId, name]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action) VALUES($1,$2,'environment',$3,'environment.created')",
        [owner, projectId, id]
      );
      return result.rows[0];
    });
  }

  async function listEnvironments(userId, projectId) {
    const result = await pool.query(
      "SELECT e.id, e.project_id, e.name, e.created_at FROM n_rp_environments e JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND p.id=$2 ORDER BY e.created_at",
      [ownerId(userId), projectId]
    );
    return result.rows;
  }

  async function createService(userId, environmentId, normalizedSpec) {
    const owner = ownerId(userId);
    return withTransaction(async client => {
      const env = await client.query(
        "SELECT e.id, p.id AS project_id FROM n_rp_environments e JOIN n_rp_projects p ON p.id=e.project_id WHERE e.id=$1 AND p.owner_user_id=$2 FOR UPDATE",
        [environmentId, owner]
      );
      if (!env.rowCount) throw Object.assign(new Error("Environment not found."), { status: 404, code: "N_RP_ENVIRONMENT_NOT_FOUND" });
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_services(id, environment_id, name, service_type, runtime, spec) VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING id, environment_id, name, service_type, runtime, lifecycle_state, created_at",
        [id, environmentId, normalizedSpec.name, normalizedSpec.type, normalizedSpec.runtime, JSON.stringify(normalizedSpec)]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'service',$3,'service.spec_saved',$4::jsonb)",
        [owner, env.rows[0].project_id, id, JSON.stringify({ executionStarted: false, provisioningStarted: false })]
      );
      return result.rows[0];
    });
  }

  async function listServices(userId, environmentId) {
    const result = await pool.query(
      "SELECT s.id, s.environment_id, s.name, s.service_type, s.runtime, s.spec, s.lifecycle_state, s.created_at, s.updated_at FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND e.id=$2 ORDER BY s.created_at DESC",
      [ownerId(userId), environmentId]
    );
    return result.rows;
  }

  async function putServiceSecret(userId, serviceId, name, value) {
    const owner = ownerId(userId);
    const secretName = String(name || "");
    if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(secretName)) {
      throw Object.assign(new Error("Secret names must use uppercase letters, digits and underscores."), { status: 400, code: "N_RP_INVALID_SECRET_NAME" });
    }
    const vault = getSecretVault();
    const encrypted = vault.encrypt({ serviceId, name: secretName, value });
    return withTransaction(async client => {
      const service = await client.query(
        "SELECT s.id, p.id AS project_id FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1 AND p.owner_user_id=$2 FOR UPDATE OF s",
        [serviceId, owner]
      );
      if (!service.rowCount) throw Object.assign(new Error("Service not found."), { status: 404, code: "N_RP_SERVICE_NOT_FOUND" });
      const result = await client.query(
        "INSERT INTO n_rp_service_secrets(service_id, name, key_version, iv, ciphertext, auth_tag) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(service_id,name) DO UPDATE SET key_version=EXCLUDED.key_version, iv=EXCLUDED.iv, ciphertext=EXCLUDED.ciphertext, auth_tag=EXCLUDED.auth_tag, updated_at=CURRENT_TIMESTAMP RETURNING name, updated_at",
        [serviceId, secretName, encrypted.keyVersion, encrypted.iv, encrypted.ciphertext, encrypted.authTag]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'service_secret',$3,'secret.updated',$4::jsonb)",
        [owner, service.rows[0].project_id, serviceId, JSON.stringify({ name: secretName, keyVersion: encrypted.keyVersion })]
      );
      return result.rows[0];
    });
  }

  async function listServiceSecretNames(userId, serviceId) {
    const result = await pool.query(
      "SELECT sec.name, sec.created_at, sec.updated_at FROM n_rp_service_secrets sec JOIN n_rp_services s ON s.id=sec.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND s.id=$2 ORDER BY sec.name",
      [ownerId(userId), serviceId]
    );
    return result.rows;
  }

  async function deleteServiceSecret(userId, serviceId, name) {
    const owner = ownerId(userId);
    const secretName = String(name || "");
    if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(secretName)) {
      throw Object.assign(new Error("Secret name is invalid."), { status: 400, code: "N_RP_INVALID_SECRET_NAME" });
    }
    return withTransaction(async client => {
      const result = await client.query(
        "DELETE FROM n_rp_service_secrets sec USING n_rp_services s, n_rp_environments e, n_rp_projects p WHERE sec.service_id=s.id AND s.id=$1 AND sec.name=$2 AND e.id=s.environment_id AND p.id=e.project_id AND p.owner_user_id=$3 RETURNING sec.name",
        [serviceId, secretName, owner]
      );
      if (!result.rowCount) throw Object.assign(new Error("Secret not found."), { status: 404, code: "N_RP_SECRET_NOT_FOUND" });
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) SELECT p.owner_user_id, p.id, 'service_secret', $1, 'secret.deleted', $2::jsonb FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1",
        [serviceId, JSON.stringify({ name: secretName })]
      );
      return { name: secretName, deleted: true };
    });
  }

  async function getServiceSecretsForExecution(serviceId) {
    const vault = getSecretVault();
    const result = await pool.query(
      "SELECT name, key_version, iv, ciphertext, auth_tag FROM n_rp_service_secrets WHERE service_id=$1 ORDER BY name",
      [serviceId]
    );
    const secrets = {};
    for (const row of result.rows) {
      secrets[row.name] = vault.decrypt({
        serviceId,
        name: row.name,
        encrypted: { keyVersion: row.key_version, iv: row.iv, ciphertext: row.ciphertext, authTag: row.auth_tag }
      });
    }
    return secrets;
  }


  async function createDeployment(userId, serviceId, idempotencyKey, sourceRevision = null) {
    const owner = ownerId(userId);
    const key = String(idempotencyKey || "").trim();
    if (key.length < 8 || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
      throw Object.assign(new Error("A valid idempotency key (8-128 safe characters) is required."), { status: 400, code: "N_RP_INVALID_IDEMPOTENCY_KEY" });
    }
    if (sourceRevision !== null && (typeof sourceRevision !== "string" || sourceRevision.length > 128 || !/^[A-Za-z0-9._/-]+$/.test(sourceRevision))) {
      throw Object.assign(new Error("Source revision must be a safe identifier of at most 128 characters."), { status: 400, code: "N_RP_INVALID_SOURCE_REVISION" });
    }
    return withTransaction(async client => {
      const service = await client.query(
        "SELECT s.id, s.environment_id, s.spec, p.id AS project_id FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1 AND p.owner_user_id=$2 FOR UPDATE OF s",
        [serviceId, owner]
      );
      if (!service.rowCount) throw Object.assign(new Error("Service not found."), { status: 404, code: "N_RP_SERVICE_NOT_FOUND" });
      const existing = await client.query(
        "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.artifact_digest, d.created_at, d.updated_at, b.id AS build_id, b.status AS build_status FROM n_rp_deployments d LEFT JOIN n_rp_builds b ON b.deployment_id=d.id WHERE d.service_id=$1 AND d.idempotency_key=$2",
        [serviceId, key]
      );
      if (existing.rowCount) return { ...existing.rows[0], idempotentReplay: true };
      const revisionResult = await client.query("SELECT COALESCE(MAX(revision),0)+1 AS revision FROM n_rp_deployments WHERE service_id=$1", [serviceId]);
      const revision = Number(revisionResult.rows[0].revision);
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_deployments(id, service_id, revision, idempotency_key, source_revision) VALUES($1,$2,$3,$4,$5) RETURNING id, service_id, revision, status, source_revision, artifact_digest, created_at, updated_at",
        [id, serviceId, revision, key, sourceRevision]
      );
      const buildId = randomUUID();
      await client.query(
        "INSERT INTO n_rp_builds(id, deployment_id, source_revision, spec_snapshot) VALUES($1,$2,$3,$4::jsonb)",
        [buildId, id, sourceRevision, JSON.stringify(service.rows[0].spec)]
      );
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','build.queued',$2::jsonb)",
        [buildId, JSON.stringify({ executionStarted: false, sourceCheckoutStarted: false })]
      );
      await client.query("UPDATE n_rp_services SET lifecycle_state='queued', updated_at=CURRENT_TIMESTAMP WHERE id=$1", [serviceId]);
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','deployment.queued',$2::jsonb)",
        [id, JSON.stringify({ executionStarted: false, provisioningStarted: false })]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'deployment',$3,'deployment.queued',$4::jsonb)",
        [owner, service.rows[0].project_id, id, JSON.stringify({ serviceId, revision, executionStarted: false })]
      );
      return { ...result.rows[0], build_id: buildId, build_status: "queued", idempotentReplay: false };
    });
  }

  async function listDeployments(userId, serviceId) {
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.artifact_digest, d.error_code, d.error_summary, d.created_at, d.updated_at FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND s.id=$2 ORDER BY d.revision DESC",
      [ownerId(userId), serviceId]
    );
    return result.rows;
  }

  async function getDeployment(userId, deploymentId) {
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.artifact_digest, d.error_code, d.error_summary, d.created_at, d.updated_at FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [ownerId(userId), deploymentId]
    );
    return result.rows[0] || null;
  }

  async function transitionDeployment(deploymentId, expectedStatus, nextStatus, metadata = {}) {
    const { canTransitionDeployment } = require("./n-rendering-power-contracts");
    if (!canTransitionDeployment(expectedStatus, nextStatus)) {
      throw Object.assign(new Error("Deployment state transition is not allowed."), { status: 409, code: "N_RP_INVALID_DEPLOYMENT_TRANSITION" });
    }
    return withTransaction(async client => {
      if (nextStatus === "deploying") {
        const newer = await client.query(
          "SELECT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$1) AS has_newer",
          [deploymentId]
        );
        if (newer.rows[0]?.has_newer) throw Object.assign(new Error("A newer deployment exists; this revision cannot be promoted."), { status: 409, code: "N_RP_DEPLOYMENT_SUPERSEDED" });
      }
      const updated = await client.query(
        "UPDATE n_rp_deployments SET status=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, service_id, revision, status, updated_at",
        [deploymentId, expectedStatus, nextStatus]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Deployment state changed or does not exist."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
      const safeMetadata = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [deploymentId, expectedStatus, nextStatus, `deployment.${nextStatus}`, JSON.stringify(safeMetadata)]
      );
      if (nextStatus === "deploying") {
        const build = await client.query(
          "SELECT d.artifact_digest, s.spec FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id WHERE d.id=$1 FOR UPDATE OF d",
          [deploymentId]
        );
        const digest = build.rows[0]?.artifact_digest;
        if (!/^sha256:[a-f0-9]{64}$/.test(String(digest || ""))) {
          throw Object.assign(new Error("A digest-verified build artifact is required before creating a runtime release."), { status: 409, code: "N_RP_BUILD_ARTIFACT_REQUIRED" });
        }
        const releaseId = randomUUID();
        const healthCheckPath = typeof build.rows[0].spec?.healthCheckPath === "string" ? build.rows[0].spec.healthCheckPath : null;
        await client.query(
          "INSERT INTO n_rp_releases(id, deployment_id, service_id, artifact_digest, health_check_path) VALUES($1,$2,$3,$4,$5)",
          [releaseId, deploymentId, updated.rows[0].service_id, digest, healthCheckPath]
        );
        await client.query(
          "INSERT INTO n_rp_release_events(release_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','release.queued',$2::jsonb)",
          [releaseId, JSON.stringify({ executionStarted: false, runtimeProvisioningStarted: false })]
        );
      }
      const serviceState = ({ queued: "queued", building: "building", built: "built", deploying: "deploying", live: "live", failed: "failed", cancelled: "stopped" })[nextStatus];
      if (serviceState) {
        await client.query("UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)", [updated.rows[0].service_id, serviceState, deploymentId]);
      }
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) SELECT p.owner_user_id, p.id, 'deployment', $1, $2, $3::jsonb FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE d.id=$1",
        [deploymentId, `deployment.${nextStatus}`, JSON.stringify({ from: expectedStatus, to: nextStatus })]
      );
      return updated.rows[0];
    });
  }

  async function listDeploymentEvents(userId, deploymentId) {
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_deployment_events ev JOIN n_rp_deployments d ON d.id=ev.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [ownerId(userId), deploymentId]
    );
    return result.rows;
  }



  async function getRelease(userId, deploymentId) {
    const result = await pool.query(
      "SELECT r.id, r.deployment_id, r.service_id, r.artifact_digest, r.status, r.runtime_provider_id, r.endpoint, r.health_check_path, r.health_check_result, r.error_code, r.error_summary, r.created_at, r.updated_at, r.ready_at, r.stopped_at FROM n_rp_releases r JOIN n_rp_deployments d ON d.id=r.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [ownerId(userId), deploymentId]
    );
    return result.rows[0] || null;
  }

  async function listReleaseEvents(userId, deploymentId) {
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_release_events ev JOIN n_rp_releases r ON r.id=ev.release_id JOIN n_rp_deployments d ON d.id=r.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [ownerId(userId), deploymentId]
    );
    return result.rows;
  }


  async function transitionRelease(releaseId, expectedStatus, nextStatus, metadata = {}) {
    const allowed = {
      queued: ["starting", "failed", "stopped"],
      starting: ["healthy", "unhealthy", "failed", "stopped"],
      unhealthy: ["starting", "failed", "stopped"],
      healthy: ["unhealthy", "stopped"]
    };
    if (!allowed[expectedStatus]?.includes(nextStatus)) {
      throw Object.assign(new Error("Runtime release state transition is not allowed."), { status: 409, code: "N_RP_INVALID_RELEASE_TRANSITION" });
    }
    const input = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
    const providerId = input.runtimeProviderId == null ? null : String(input.runtimeProviderId);
    const endpoint = input.endpoint == null ? null : String(input.endpoint);
    if (nextStatus === "starting" && (!providerId || !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(providerId))) {
      throw Object.assign(new Error("Starting a release requires a valid registered runtime provider identifier."), { status: 400, code: "N_RP_INVALID_RUNTIME_PROVIDER" });
    }
    if (endpoint !== null) {
      let parsed;
      try { parsed = new URL(endpoint); } catch { parsed = null; }
      if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw Object.assign(new Error("Runtime endpoint must be a credential-free HTTP(S) URL without query or fragment."), { status: 400, code: "N_RP_INVALID_RUNTIME_ENDPOINT" });
      }
    }
    let health = null;
    if (nextStatus === "healthy" || nextStatus === "unhealthy") {
      const rawHealth = input.healthCheck;
      const allowedHealthKeys = new Set(["healthy", "statusCode", "latencyMs", "checkedAt"]);
      if (!rawHealth || typeof rawHealth !== "object" || Array.isArray(rawHealth) ||
          Object.keys(rawHealth).some(key => !allowedHealthKeys.has(key)) || typeof rawHealth.healthy !== "boolean" ||
          (rawHealth.statusCode !== undefined && (!Number.isInteger(rawHealth.statusCode) || rawHealth.statusCode < 100 || rawHealth.statusCode > 599)) ||
          (rawHealth.latencyMs !== undefined && (!Number.isFinite(rawHealth.latencyMs) || rawHealth.latencyMs < 0 || rawHealth.latencyMs > 600000)) ||
          (rawHealth.checkedAt !== undefined && (typeof rawHealth.checkedAt !== "string" || Number.isNaN(Date.parse(rawHealth.checkedAt))))) {
        throw Object.assign(new Error("A release health transition requires a valid structured health-check result without extra fields."), { status: 400, code: "N_RP_INVALID_HEALTH_RESULT" });
      }
      health = {
        healthy: rawHealth.healthy,
        ...(rawHealth.statusCode !== undefined ? { statusCode: rawHealth.statusCode } : {}),
        ...(rawHealth.latencyMs !== undefined ? { latencyMs: rawHealth.latencyMs } : {}),
        ...(rawHealth.checkedAt !== undefined ? { checkedAt: rawHealth.checkedAt } : {})
      };
      if ((nextStatus === "healthy") !== health.healthy) {
        throw Object.assign(new Error("Health result does not match requested release state."), { status: 400, code: "N_RP_HEALTH_STATE_MISMATCH" });
      }
    }
    if (input.reason !== undefined && (typeof input.reason !== "string" || input.reason.length > 200 || /token|password|secret|credential|api.?key/i.test(input.reason))) {
      throw Object.assign(new Error("Release reason must be short and must not contain secret-like content."), { status: 400, code: "N_RP_INVALID_RELEASE_REASON" });
    }
    return withTransaction(async client => {
      const updated = await client.query(
        "UPDATE n_rp_releases SET status=$3, runtime_provider_id=COALESCE($4,runtime_provider_id), endpoint=COALESCE($5,endpoint), health_check_result=COALESCE($6::jsonb,health_check_result), ready_at=CASE WHEN $3='healthy' THEN CURRENT_TIMESTAMP ELSE ready_at END, stopped_at=CASE WHEN $3='stopped' THEN CURRENT_TIMESTAMP ELSE stopped_at END, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, deployment_id, service_id, status, runtime_provider_id, endpoint, health_check_result",
        [releaseId, expectedStatus, nextStatus, providerId, endpoint, health ? JSON.stringify(health) : null]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Release state changed or does not exist."), { status: 409, code: "N_RP_RELEASE_STATE_CONFLICT" });
      const eventMetadata = {
        runtimeProviderId: providerId,
        endpoint,
        healthCheck: health,
        reason: typeof input.reason === "string" ? input.reason.slice(0, 200) : undefined
      };
      await client.query(
        "INSERT INTO n_rp_release_events(release_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [releaseId, expectedStatus, nextStatus, `release.${nextStatus}`, JSON.stringify(eventMetadata)]
      );
      if (nextStatus === "healthy" || nextStatus === "failed") {
        const deploymentStatus = nextStatus === "healthy" ? "live" : "failed";
        const deployment = await client.query(
          "UPDATE n_rp_deployments SET status=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='deploying' RETURNING id, service_id",
          [updated.rows[0].deployment_id, deploymentStatus]
        );
        if (!deployment.rowCount) throw Object.assign(new Error("Deployment is not awaiting runtime health promotion."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
        await client.query(
          "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'deploying',$2,$3,$4::jsonb)",
          [updated.rows[0].deployment_id, deploymentStatus, `deployment.${deploymentStatus}`, JSON.stringify({ releaseId })]
        );
        await client.query(
          "UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)",
          [deployment.rows[0].service_id, deploymentStatus, updated.rows[0].deployment_id]
        );
      }
      return updated.rows[0];
    });
  }

  async function getBuild(userId, deploymentId) {
    const result = await pool.query(
      "SELECT b.id, b.deployment_id, b.status, b.source_revision, b.builder_provider_id, b.artifact_digest, b.artifact_reference, b.sbom_digest, b.provenance, b.error_code, b.error_summary, b.created_at, b.updated_at FROM n_rp_builds b JOIN n_rp_deployments d ON d.id=b.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [ownerId(userId), deploymentId]
    );
    return result.rows[0] || null;
  }

  async function listQueuedBuilds(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20));
    const result = await pool.query(
      "SELECT b.id, b.deployment_id, b.status, b.source_revision, b.spec_snapshot, d.service_id FROM n_rp_builds b JOIN n_rp_deployments d ON d.id=b.deployment_id WHERE b.status='queued' ORDER BY b.created_at, b.id LIMIT $1",
      [safeLimit]
    );
    return result.rows;
  }

  async function listBuildEvents(userId, deploymentId) {
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_build_events ev JOIN n_rp_builds b ON b.id=ev.build_id JOIN n_rp_deployments d ON d.id=b.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [ownerId(userId), deploymentId]
    );
    return result.rows;
  }

  async function transitionBuild(buildId, expectedStatus, nextStatus, metadata = {}) {
    const allowed = { queued: ["building", "failed", "cancelled"], building: ["succeeded", "failed", "cancelled"], succeeded: [], failed: [], cancelled: [] };
    if (!allowed[expectedStatus]?.includes(nextStatus)) {
      throw Object.assign(new Error("Build state transition is not allowed."), { status: 409, code: "N_RP_INVALID_BUILD_TRANSITION" });
    }
    return withTransaction(async client => {
      const updated = await client.query(
        "UPDATE n_rp_builds SET status=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, deployment_id, status, source_revision, updated_at",
        [buildId, expectedStatus, nextStatus]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Build state changed or does not exist."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      const safeMetadata = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [buildId, expectedStatus, nextStatus, `build.${nextStatus}`, JSON.stringify(safeMetadata)]
      );
      const deploymentState = ({ building: "building", failed: "failed", cancelled: "cancelled" })[nextStatus];
      if (deploymentState) {
        const deployment = await client.query(
          "UPDATE n_rp_deployments SET status=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status IN ('queued','building') RETURNING id, service_id",
          [updated.rows[0].deployment_id, deploymentState]
        );
        if (!deployment.rowCount) throw Object.assign(new Error("Deployment is not in a build-compatible state."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
        await client.query(
          "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
          [updated.rows[0].deployment_id, expectedStatus === "queued" ? "queued" : "building", deploymentState, `deployment.${deploymentState}`, JSON.stringify({ source: "native-build-controller" })]
        );
        const serviceState = deploymentState === "cancelled" ? "stopped" : deploymentState;
        await client.query("UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)", [deployment.rows[0].service_id, serviceState, updated.rows[0].deployment_id]);
      }
      return updated.rows[0];
    });
  }

  async function recordBuildArtifact(buildId, artifact) {
    const digest = String(artifact?.digest || "");
    const reference = String(artifact?.reference || "");
    const sbomDigest = artifact?.sbomDigest == null ? null : String(artifact.sbomDigest);
    const builderId = String(artifact?.builderProviderId || "");
    const provenance = artifact?.provenance;
    if (!/^sha256:[a-f0-9]{64}$/.test(digest) ||
        !/^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(reference) || !reference.endsWith("@" + digest) ||
        (sbomDigest !== null && !/^sha256:[a-f0-9]{64}$/.test(sbomDigest)) ||
        !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(builderId) ||
        !provenance || typeof provenance !== "object" || Array.isArray(provenance) || provenance.builderId !== builderId || JSON.stringify(provenance).length > 32768 || /secret|token|password|credential|api.?key|private.?key/i.test(JSON.stringify(provenance))) {
      throw Object.assign(new Error("Build artifact must include verified SHA-256 digest, immutable OCI reference, builder identity and provenance."), { status: 400, code: "N_RP_INVALID_BUILD_ARTIFACT" });
    }
    return withTransaction(async client => {
      const current = await client.query("SELECT source_revision FROM n_rp_builds WHERE id=$1 AND status='building' FOR UPDATE", [buildId]);
      if (!current.rowCount) throw Object.assign(new Error("Build must be in building state before an artifact can be recorded."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      if (provenance.sourceRevision !== undefined && provenance.sourceRevision !== current.rows[0].source_revision) {
        throw Object.assign(new Error("Build provenance source revision does not match the queued source revision."), { status: 400, code: "N_RP_BUILD_PROVENANCE_MISMATCH" });
      }
      const updated = await client.query(
        "UPDATE n_rp_builds SET status='succeeded', builder_provider_id=$2, artifact_digest=$3, artifact_reference=$4, sbom_digest=$5, provenance=$6::jsonb, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='building' RETURNING id, deployment_id, status, artifact_digest, artifact_reference, sbom_digest",
        [buildId, builderId, digest, reference, sbomDigest, JSON.stringify(provenance)]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Build must be in building state before an artifact can be recorded."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,'building','succeeded','build.artifact_recorded',$2::jsonb)",
        [buildId, JSON.stringify({ builderProviderId: builderId, artifactDigest: digest, sbomDigest })]
      );
      const deployment = await client.query(
        "UPDATE n_rp_deployments SET status='built', artifact_digest=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='building' RETURNING id, service_id",
        [updated.rows[0].deployment_id, digest]
      );
      if (!deployment.rowCount) throw Object.assign(new Error("Deployment must be building before build artifacts can be attached."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'building','built','deployment.build_completed',$2::jsonb)",
        [updated.rows[0].deployment_id, JSON.stringify({ artifactDigest: digest })]
      );
      await client.query("UPDATE n_rp_services SET lifecycle_state='built', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$2)", [deployment.rows[0].service_id, updated.rows[0].deployment_id]);
      return updated.rows[0];
    });
  }

  async function listQueuedDeployments(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20));
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, s.spec, s.service_type, s.runtime, s.name AS service_name FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id WHERE d.status='queued' ORDER BY d.created_at, d.id LIMIT $1",
      [safeLimit]
    );
    return result.rows;
  }

  return { ensureSchema, createProject, listProjects, createEnvironment, listEnvironments, createService, listServices, putServiceSecret, listServiceSecretNames, deleteServiceSecret, getServiceSecretsForExecution, createDeployment, listDeployments, getDeployment, transitionDeployment, listDeploymentEvents, listQueuedDeployments, getBuild, listQueuedBuilds, listBuildEvents, getRelease, listReleaseEvents, transitionRelease, transitionBuild, recordBuildArtifact };
}

module.exports = { createNativeNRenderingPowerStore };
),
        service_type TEXT NOT NULL CHECK (service_type IN ('web','private','static','worker','cron')),
        runtime TEXT NOT NULL CHECK (runtime IN ('docker','node','python','static')),
        spec JSONB NOT NULL,
        lifecycle_state TEXT NOT NULL DEFAULT 'spec_saved'
          CHECK (lifecycle_state IN ('spec_saved','queued','building','built','deploying','live','failed','stopped')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(environment_id, name)
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_services_environment
        ON n_rp_services(environment_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS n_rp_service_secrets (
        service_id UUID NOT NULL REFERENCES n_rp_services(id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (name ~ '^[A-Z][A-Z0-9_]{0,127}
      CREATE TABLE IF NOT EXISTS n_rp_deployments (
        id UUID PRIMARY KEY,
        service_id UUID NOT NULL REFERENCES n_rp_services(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK (revision > 0),
        idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','building','built','deploying','live','failed','cancelled','superseded','rolled_back')),
        source_revision TEXT,
        artifact_digest TEXT,
        error_code TEXT,
        error_summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(service_id, revision),
        UNIQUE(service_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_deployments_service_created
        ON n_rp_deployments(service_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_n_rp_deployments_queue
        ON n_rp_deployments(status, created_at) WHERE status = 'queued';

      CREATE TABLE IF NOT EXISTS n_rp_deployment_events (
        id BIGSERIAL PRIMARY KEY,
        deployment_id UUID NOT NULL REFERENCES n_rp_deployments(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        event_type TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_deployment_events_deployment
        ON n_rp_deployment_events(deployment_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_builds (
        id UUID PRIMARY KEY,
        deployment_id UUID NOT NULL UNIQUE REFERENCES n_rp_deployments(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','building','succeeded','failed','cancelled')),
        source_revision TEXT,
        spec_snapshot JSONB NOT NULL,
        builder_provider_id TEXT,
        artifact_digest TEXT CHECK (artifact_digest IS NULL OR artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
        artifact_reference TEXT,
        sbom_digest TEXT CHECK (sbom_digest IS NULL OR sbom_digest ~ '^sha256:[a-f0-9]{64}$'),
        provenance JSONB,
        error_code TEXT,
        error_summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_builds_queue
        ON n_rp_builds(status, created_at) WHERE status='queued';

      CREATE TABLE IF NOT EXISTS n_rp_build_events (
        id BIGSERIAL PRIMARY KEY,
        build_id UUID NOT NULL REFERENCES n_rp_builds(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        event_type TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_build_events_build
        ON n_rp_build_events(build_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_releases (
        id UUID PRIMARY KEY,
        deployment_id UUID NOT NULL UNIQUE REFERENCES n_rp_deployments(id) ON DELETE CASCADE,
        service_id UUID NOT NULL REFERENCES n_rp_services(id) ON DELETE CASCADE,
        artifact_digest TEXT NOT NULL CHECK (artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','starting','healthy','unhealthy','failed','stopped','rolled_back')),
        runtime_provider_id TEXT,
        endpoint TEXT,
        health_check_path TEXT,
        health_check_result JSONB,
        error_code TEXT,
        error_summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ready_at TIMESTAMPTZ,
        stopped_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_releases_service_created
        ON n_rp_releases(service_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS n_rp_release_events (
        id BIGSERIAL PRIMARY KEY,
        release_id UUID NOT NULL REFERENCES n_rp_releases(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        event_type TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_release_events_release
        ON n_rp_release_events(release_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_audit_events (
        id BIGSERIAL PRIMARY KEY,
        owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id UUID REFERENCES n_rp_projects(id) ON DELETE SET NULL,
        resource_type TEXT NOT NULL,
        resource_id UUID,
        action TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_audit_owner_created
        ON n_rp_audit_events(owner_user_id, created_at DESC);
    `);
  }

  async function withTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  function ownerId(value) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) throw Object.assign(new Error("Authenticated owner identity is invalid."), { status: 401, code: "N_RP_INVALID_OWNER" });
    return parsed;
  }

  async function createProject(userId, input) {
    const owner = ownerId(userId);
    const slug = String(input?.slug || "").trim().toLowerCase();
    const name = String(input?.name || "").trim();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) || !name || name.length > 120) {
      throw Object.assign(new Error("Project requires a valid slug and a name of 1-120 characters."), { status: 400, code: "N_RP_INVALID_PROJECT" });
    }
    const id = randomUUID();
    return withTransaction(async client => {
      const result = await client.query(
        "INSERT INTO n_rp_projects(id, owner_user_id, slug, name) VALUES($1,$2,$3,$4) RETURNING id, slug, name, created_at",
        [id, owner, slug, name]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action) VALUES($1,$2,'project',$2,'project.created')",
        [owner, id]
      );
      return result.rows[0];
    });
  }

  async function listProjects(userId) {
    const result = await pool.query(
      "SELECT id, slug, name, created_at, updated_at FROM n_rp_projects WHERE owner_user_id=$1 ORDER BY created_at DESC",
      [ownerId(userId)]
    );
    return result.rows;
  }

  async function createEnvironment(userId, projectId, input) {
    const owner = ownerId(userId);
    const name = String(input?.name || "").trim().toLowerCase();
    if (!/^(production|staging|development|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/.test(name)) {
      throw Object.assign(new Error("Environment name is invalid."), { status: 400, code: "N_RP_INVALID_ENVIRONMENT" });
    }
    return withTransaction(async client => {
      const project = await client.query("SELECT id FROM n_rp_projects WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [projectId, owner]);
      if (!project.rowCount) throw Object.assign(new Error("Project not found."), { status: 404, code: "N_RP_PROJECT_NOT_FOUND" });
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_environments(id, project_id, name) VALUES($1,$2,$3) RETURNING id, project_id, name, created_at",
        [id, projectId, name]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action) VALUES($1,$2,'environment',$3,'environment.created')",
        [owner, projectId, id]
      );
      return result.rows[0];
    });
  }

  async function listEnvironments(userId, projectId) {
    const result = await pool.query(
      "SELECT e.id, e.project_id, e.name, e.created_at FROM n_rp_environments e JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND p.id=$2 ORDER BY e.created_at",
      [ownerId(userId), projectId]
    );
    return result.rows;
  }

  async function createService(userId, environmentId, normalizedSpec) {
    const owner = ownerId(userId);
    return withTransaction(async client => {
      const env = await client.query(
        "SELECT e.id, p.id AS project_id FROM n_rp_environments e JOIN n_rp_projects p ON p.id=e.project_id WHERE e.id=$1 AND p.owner_user_id=$2 FOR UPDATE",
        [environmentId, owner]
      );
      if (!env.rowCount) throw Object.assign(new Error("Environment not found."), { status: 404, code: "N_RP_ENVIRONMENT_NOT_FOUND" });
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_services(id, environment_id, name, service_type, runtime, spec) VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING id, environment_id, name, service_type, runtime, lifecycle_state, created_at",
        [id, environmentId, normalizedSpec.name, normalizedSpec.type, normalizedSpec.runtime, JSON.stringify(normalizedSpec)]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'service',$3,'service.spec_saved',$4::jsonb)",
        [owner, env.rows[0].project_id, id, JSON.stringify({ executionStarted: false, provisioningStarted: false })]
      );
      return result.rows[0];
    });
  }

  async function listServices(userId, environmentId) {
    const result = await pool.query(
      "SELECT s.id, s.environment_id, s.name, s.service_type, s.runtime, s.spec, s.lifecycle_state, s.created_at, s.updated_at FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND e.id=$2 ORDER BY s.created_at DESC",
      [ownerId(userId), environmentId]
    );
    return result.rows;
  }

  async function createDeployment(userId, serviceId, idempotencyKey, sourceRevision = null) {
    const owner = ownerId(userId);
    const key = String(idempotencyKey || "").trim();
    if (key.length < 8 || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
      throw Object.assign(new Error("A valid idempotency key (8-128 safe characters) is required."), { status: 400, code: "N_RP_INVALID_IDEMPOTENCY_KEY" });
    }
    if (sourceRevision !== null && (typeof sourceRevision !== "string" || sourceRevision.length > 128 || !/^[A-Za-z0-9._/-]+$/.test(sourceRevision))) {
      throw Object.assign(new Error("Source revision must be a safe identifier of at most 128 characters."), { status: 400, code: "N_RP_INVALID_SOURCE_REVISION" });
    }
    return withTransaction(async client => {
      const service = await client.query(
        "SELECT s.id, s.environment_id, s.spec, p.id AS project_id FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1 AND p.owner_user_id=$2 FOR UPDATE OF s",
        [serviceId, owner]
      );
      if (!service.rowCount) throw Object.assign(new Error("Service not found."), { status: 404, code: "N_RP_SERVICE_NOT_FOUND" });
      const existing = await client.query(
        "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.artifact_digest, d.created_at, d.updated_at, b.id AS build_id, b.status AS build_status FROM n_rp_deployments d LEFT JOIN n_rp_builds b ON b.deployment_id=d.id WHERE d.service_id=$1 AND d.idempotency_key=$2",
        [serviceId, key]
      );
      if (existing.rowCount) return { ...existing.rows[0], idempotentReplay: true };
      const revisionResult = await client.query("SELECT COALESCE(MAX(revision),0)+1 AS revision FROM n_rp_deployments WHERE service_id=$1", [serviceId]);
      const revision = Number(revisionResult.rows[0].revision);
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_deployments(id, service_id, revision, idempotency_key, source_revision) VALUES($1,$2,$3,$4,$5) RETURNING id, service_id, revision, status, source_revision, artifact_digest, created_at, updated_at",
        [id, serviceId, revision, key, sourceRevision]
      );
      const buildId = randomUUID();
      await client.query(
        "INSERT INTO n_rp_builds(id, deployment_id, source_revision, spec_snapshot) VALUES($1,$2,$3,$4::jsonb)",
        [buildId, id, sourceRevision, JSON.stringify(service.rows[0].spec)]
      );
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','build.queued',$2::jsonb)",
        [buildId, JSON.stringify({ executionStarted: false, sourceCheckoutStarted: false })]
      );
      await client.query("UPDATE n_rp_services SET lifecycle_state='queued', updated_at=CURRENT_TIMESTAMP WHERE id=$1", [serviceId]);
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','deployment.queued',$2::jsonb)",
        [id, JSON.stringify({ executionStarted: false, provisioningStarted: false })]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'deployment',$3,'deployment.queued',$4::jsonb)",
        [owner, service.rows[0].project_id, id, JSON.stringify({ serviceId, revision, executionStarted: false })]
      );
      return { ...result.rows[0], build_id: buildId, build_status: "queued", idempotentReplay: false };
    });
  }

  async function listDeployments(userId, serviceId) {
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.artifact_digest, d.error_code, d.error_summary, d.created_at, d.updated_at FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND s.id=$2 ORDER BY d.revision DESC",
      [ownerId(userId), serviceId]
    );
    return result.rows;
  }

  async function getDeployment(userId, deploymentId) {
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.artifact_digest, d.error_code, d.error_summary, d.created_at, d.updated_at FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [ownerId(userId), deploymentId]
    );
    return result.rows[0] || null;
  }

  async function transitionDeployment(deploymentId, expectedStatus, nextStatus, metadata = {}) {
    const { canTransitionDeployment } = require("./n-rendering-power-contracts");
    if (!canTransitionDeployment(expectedStatus, nextStatus)) {
      throw Object.assign(new Error("Deployment state transition is not allowed."), { status: 409, code: "N_RP_INVALID_DEPLOYMENT_TRANSITION" });
    }
    return withTransaction(async client => {
      if (nextStatus === "deploying") {
        const newer = await client.query(
          "SELECT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$1) AS has_newer",
          [deploymentId]
        );
        if (newer.rows[0]?.has_newer) throw Object.assign(new Error("A newer deployment exists; this revision cannot be promoted."), { status: 409, code: "N_RP_DEPLOYMENT_SUPERSEDED" });
      }
      const updated = await client.query(
        "UPDATE n_rp_deployments SET status=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, service_id, revision, status, updated_at",
        [deploymentId, expectedStatus, nextStatus]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Deployment state changed or does not exist."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
      const safeMetadata = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [deploymentId, expectedStatus, nextStatus, `deployment.${nextStatus}`, JSON.stringify(safeMetadata)]
      );
      if (nextStatus === "deploying") {
        const build = await client.query(
          "SELECT d.artifact_digest, s.spec FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id WHERE d.id=$1 FOR UPDATE OF d",
          [deploymentId]
        );
        const digest = build.rows[0]?.artifact_digest;
        if (!/^sha256:[a-f0-9]{64}$/.test(String(digest || ""))) {
          throw Object.assign(new Error("A digest-verified build artifact is required before creating a runtime release."), { status: 409, code: "N_RP_BUILD_ARTIFACT_REQUIRED" });
        }
        const releaseId = randomUUID();
        const healthCheckPath = typeof build.rows[0].spec?.healthCheckPath === "string" ? build.rows[0].spec.healthCheckPath : null;
        await client.query(
          "INSERT INTO n_rp_releases(id, deployment_id, service_id, artifact_digest, health_check_path) VALUES($1,$2,$3,$4,$5)",
          [releaseId, deploymentId, updated.rows[0].service_id, digest, healthCheckPath]
        );
        await client.query(
          "INSERT INTO n_rp_release_events(release_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','release.queued',$2::jsonb)",
          [releaseId, JSON.stringify({ executionStarted: false, runtimeProvisioningStarted: false })]
        );
      }
      const serviceState = ({ queued: "queued", building: "building", built: "built", deploying: "deploying", live: "live", failed: "failed", cancelled: "stopped" })[nextStatus];
      if (serviceState) {
        await client.query("UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)", [updated.rows[0].service_id, serviceState, deploymentId]);
      }
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) SELECT p.owner_user_id, p.id, 'deployment', $1, $2, $3::jsonb FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE d.id=$1",
        [deploymentId, `deployment.${nextStatus}`, JSON.stringify({ from: expectedStatus, to: nextStatus })]
      );
      return updated.rows[0];
    });
  }

  async function listDeploymentEvents(userId, deploymentId) {
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_deployment_events ev JOIN n_rp_deployments d ON d.id=ev.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [ownerId(userId), deploymentId]
    );
    return result.rows;
  }



  async function getRelease(userId, deploymentId) {
    const result = await pool.query(
      "SELECT r.id, r.deployment_id, r.service_id, r.artifact_digest, r.status, r.runtime_provider_id, r.endpoint, r.health_check_path, r.health_check_result, r.error_code, r.error_summary, r.created_at, r.updated_at, r.ready_at, r.stopped_at FROM n_rp_releases r JOIN n_rp_deployments d ON d.id=r.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [ownerId(userId), deploymentId]
    );
    return result.rows[0] || null;
  }

  async function listReleaseEvents(userId, deploymentId) {
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_release_events ev JOIN n_rp_releases r ON r.id=ev.release_id JOIN n_rp_deployments d ON d.id=r.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [ownerId(userId), deploymentId]
    );
    return result.rows;
  }


  async function transitionRelease(releaseId, expectedStatus, nextStatus, metadata = {}) {
    const allowed = {
      queued: ["starting", "failed", "stopped"],
      starting: ["healthy", "unhealthy", "failed", "stopped"],
      unhealthy: ["starting", "failed", "stopped"],
      healthy: ["unhealthy", "stopped"]
    };
    if (!allowed[expectedStatus]?.includes(nextStatus)) {
      throw Object.assign(new Error("Runtime release state transition is not allowed."), { status: 409, code: "N_RP_INVALID_RELEASE_TRANSITION" });
    }
    const input = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
    const providerId = input.runtimeProviderId == null ? null : String(input.runtimeProviderId);
    const endpoint = input.endpoint == null ? null : String(input.endpoint);
    if (nextStatus === "starting" && (!providerId || !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(providerId))) {
      throw Object.assign(new Error("Starting a release requires a valid registered runtime provider identifier."), { status: 400, code: "N_RP_INVALID_RUNTIME_PROVIDER" });
    }
    if (endpoint !== null) {
      let parsed;
      try { parsed = new URL(endpoint); } catch { parsed = null; }
      if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw Object.assign(new Error("Runtime endpoint must be a credential-free HTTP(S) URL without query or fragment."), { status: 400, code: "N_RP_INVALID_RUNTIME_ENDPOINT" });
      }
    }
    let health = null;
    if (nextStatus === "healthy" || nextStatus === "unhealthy") {
      const rawHealth = input.healthCheck;
      const allowedHealthKeys = new Set(["healthy", "statusCode", "latencyMs", "checkedAt"]);
      if (!rawHealth || typeof rawHealth !== "object" || Array.isArray(rawHealth) ||
          Object.keys(rawHealth).some(key => !allowedHealthKeys.has(key)) || typeof rawHealth.healthy !== "boolean" ||
          (rawHealth.statusCode !== undefined && (!Number.isInteger(rawHealth.statusCode) || rawHealth.statusCode < 100 || rawHealth.statusCode > 599)) ||
          (rawHealth.latencyMs !== undefined && (!Number.isFinite(rawHealth.latencyMs) || rawHealth.latencyMs < 0 || rawHealth.latencyMs > 600000)) ||
          (rawHealth.checkedAt !== undefined && (typeof rawHealth.checkedAt !== "string" || Number.isNaN(Date.parse(rawHealth.checkedAt))))) {
        throw Object.assign(new Error("A release health transition requires a valid structured health-check result without extra fields."), { status: 400, code: "N_RP_INVALID_HEALTH_RESULT" });
      }
      health = {
        healthy: rawHealth.healthy,
        ...(rawHealth.statusCode !== undefined ? { statusCode: rawHealth.statusCode } : {}),
        ...(rawHealth.latencyMs !== undefined ? { latencyMs: rawHealth.latencyMs } : {}),
        ...(rawHealth.checkedAt !== undefined ? { checkedAt: rawHealth.checkedAt } : {})
      };
      if ((nextStatus === "healthy") !== health.healthy) {
        throw Object.assign(new Error("Health result does not match requested release state."), { status: 400, code: "N_RP_HEALTH_STATE_MISMATCH" });
      }
    }
    if (input.reason !== undefined && (typeof input.reason !== "string" || input.reason.length > 200 || /token|password|secret|credential|api.?key/i.test(input.reason))) {
      throw Object.assign(new Error("Release reason must be short and must not contain secret-like content."), { status: 400, code: "N_RP_INVALID_RELEASE_REASON" });
    }
    return withTransaction(async client => {
      const updated = await client.query(
        "UPDATE n_rp_releases SET status=$3, runtime_provider_id=COALESCE($4,runtime_provider_id), endpoint=COALESCE($5,endpoint), health_check_result=COALESCE($6::jsonb,health_check_result), ready_at=CASE WHEN $3='healthy' THEN CURRENT_TIMESTAMP ELSE ready_at END, stopped_at=CASE WHEN $3='stopped' THEN CURRENT_TIMESTAMP ELSE stopped_at END, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, deployment_id, service_id, status, runtime_provider_id, endpoint, health_check_result",
        [releaseId, expectedStatus, nextStatus, providerId, endpoint, health ? JSON.stringify(health) : null]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Release state changed or does not exist."), { status: 409, code: "N_RP_RELEASE_STATE_CONFLICT" });
      const eventMetadata = {
        runtimeProviderId: providerId,
        endpoint,
        healthCheck: health,
        reason: typeof input.reason === "string" ? input.reason.slice(0, 200) : undefined
      };
      await client.query(
        "INSERT INTO n_rp_release_events(release_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [releaseId, expectedStatus, nextStatus, `release.${nextStatus}`, JSON.stringify(eventMetadata)]
      );
      if (nextStatus === "healthy" || nextStatus === "failed") {
        const deploymentStatus = nextStatus === "healthy" ? "live" : "failed";
        const deployment = await client.query(
          "UPDATE n_rp_deployments SET status=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='deploying' RETURNING id, service_id",
          [updated.rows[0].deployment_id, deploymentStatus]
        );
        if (!deployment.rowCount) throw Object.assign(new Error("Deployment is not awaiting runtime health promotion."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
        await client.query(
          "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'deploying',$2,$3,$4::jsonb)",
          [updated.rows[0].deployment_id, deploymentStatus, `deployment.${deploymentStatus}`, JSON.stringify({ releaseId })]
        );
        await client.query(
          "UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)",
          [deployment.rows[0].service_id, deploymentStatus, updated.rows[0].deployment_id]
        );
      }
      return updated.rows[0];
    });
  }

  async function getBuild(userId, deploymentId) {
    const result = await pool.query(
      "SELECT b.id, b.deployment_id, b.status, b.source_revision, b.builder_provider_id, b.artifact_digest, b.artifact_reference, b.sbom_digest, b.provenance, b.error_code, b.error_summary, b.created_at, b.updated_at FROM n_rp_builds b JOIN n_rp_deployments d ON d.id=b.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [ownerId(userId), deploymentId]
    );
    return result.rows[0] || null;
  }

  async function listQueuedBuilds(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20));
    const result = await pool.query(
      "SELECT b.id, b.deployment_id, b.status, b.source_revision, b.spec_snapshot, d.service_id FROM n_rp_builds b JOIN n_rp_deployments d ON d.id=b.deployment_id WHERE b.status='queued' ORDER BY b.created_at, b.id LIMIT $1",
      [safeLimit]
    );
    return result.rows;
  }

  async function listBuildEvents(userId, deploymentId) {
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_build_events ev JOIN n_rp_builds b ON b.id=ev.build_id JOIN n_rp_deployments d ON d.id=b.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [ownerId(userId), deploymentId]
    );
    return result.rows;
  }

  async function transitionBuild(buildId, expectedStatus, nextStatus, metadata = {}) {
    const allowed = { queued: ["building", "failed", "cancelled"], building: ["succeeded", "failed", "cancelled"], succeeded: [], failed: [], cancelled: [] };
    if (!allowed[expectedStatus]?.includes(nextStatus)) {
      throw Object.assign(new Error("Build state transition is not allowed."), { status: 409, code: "N_RP_INVALID_BUILD_TRANSITION" });
    }
    return withTransaction(async client => {
      const updated = await client.query(
        "UPDATE n_rp_builds SET status=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, deployment_id, status, source_revision, updated_at",
        [buildId, expectedStatus, nextStatus]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Build state changed or does not exist."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      const safeMetadata = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [buildId, expectedStatus, nextStatus, `build.${nextStatus}`, JSON.stringify(safeMetadata)]
      );
      const deploymentState = ({ building: "building", failed: "failed", cancelled: "cancelled" })[nextStatus];
      if (deploymentState) {
        const deployment = await client.query(
          "UPDATE n_rp_deployments SET status=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status IN ('queued','building') RETURNING id, service_id",
          [updated.rows[0].deployment_id, deploymentState]
        );
        if (!deployment.rowCount) throw Object.assign(new Error("Deployment is not in a build-compatible state."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
        await client.query(
          "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
          [updated.rows[0].deployment_id, expectedStatus === "queued" ? "queued" : "building", deploymentState, `deployment.${deploymentState}`, JSON.stringify({ source: "native-build-controller" })]
        );
        const serviceState = deploymentState === "cancelled" ? "stopped" : deploymentState;
        await client.query("UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)", [deployment.rows[0].service_id, serviceState, updated.rows[0].deployment_id]);
      }
      return updated.rows[0];
    });
  }

  async function recordBuildArtifact(buildId, artifact) {
    const digest = String(artifact?.digest || "");
    const reference = String(artifact?.reference || "");
    const sbomDigest = artifact?.sbomDigest == null ? null : String(artifact.sbomDigest);
    const builderId = String(artifact?.builderProviderId || "");
    const provenance = artifact?.provenance;
    if (!/^sha256:[a-f0-9]{64}$/.test(digest) ||
        !/^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(reference) || !reference.endsWith("@" + digest) ||
        (sbomDigest !== null && !/^sha256:[a-f0-9]{64}$/.test(sbomDigest)) ||
        !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(builderId) ||
        !provenance || typeof provenance !== "object" || Array.isArray(provenance) || provenance.builderId !== builderId || JSON.stringify(provenance).length > 32768 || /secret|token|password|credential|api.?key|private.?key/i.test(JSON.stringify(provenance))) {
      throw Object.assign(new Error("Build artifact must include verified SHA-256 digest, immutable OCI reference, builder identity and provenance."), { status: 400, code: "N_RP_INVALID_BUILD_ARTIFACT" });
    }
    return withTransaction(async client => {
      const current = await client.query("SELECT source_revision FROM n_rp_builds WHERE id=$1 AND status='building' FOR UPDATE", [buildId]);
      if (!current.rowCount) throw Object.assign(new Error("Build must be in building state before an artifact can be recorded."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      if (provenance.sourceRevision !== undefined && provenance.sourceRevision !== current.rows[0].source_revision) {
        throw Object.assign(new Error("Build provenance source revision does not match the queued source revision."), { status: 400, code: "N_RP_BUILD_PROVENANCE_MISMATCH" });
      }
      const updated = await client.query(
        "UPDATE n_rp_builds SET status='succeeded', builder_provider_id=$2, artifact_digest=$3, artifact_reference=$4, sbom_digest=$5, provenance=$6::jsonb, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='building' RETURNING id, deployment_id, status, artifact_digest, artifact_reference, sbom_digest",
        [buildId, builderId, digest, reference, sbomDigest, JSON.stringify(provenance)]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Build must be in building state before an artifact can be recorded."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,'building','succeeded','build.artifact_recorded',$2::jsonb)",
        [buildId, JSON.stringify({ builderProviderId: builderId, artifactDigest: digest, sbomDigest })]
      );
      const deployment = await client.query(
        "UPDATE n_rp_deployments SET status='built', artifact_digest=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='building' RETURNING id, service_id",
        [updated.rows[0].deployment_id, digest]
      );
      if (!deployment.rowCount) throw Object.assign(new Error("Deployment must be building before build artifacts can be attached."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'building','built','deployment.build_completed',$2::jsonb)",
        [updated.rows[0].deployment_id, JSON.stringify({ artifactDigest: digest })]
      );
      await client.query("UPDATE n_rp_services SET lifecycle_state='built', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$2)", [deployment.rows[0].service_id, updated.rows[0].deployment_id]);
      return updated.rows[0];
    });
  }

  async function listQueuedDeployments(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20));
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, s.spec, s.service_type, s.runtime, s.name AS service_name FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id WHERE d.status='queued' ORDER BY d.created_at, d.id LIMIT $1",
      [safeLimit]
    );
    return result.rows;
  }

  return { ensureSchema, createProject, listProjects, createEnvironment, listEnvironments, createService, listServices, createDeployment, listDeployments, getDeployment, transitionDeployment, listDeploymentEvents, listQueuedDeployments, getBuild, listQueuedBuilds, listBuildEvents, getRelease, listReleaseEvents, transitionRelease, transitionBuild, recordBuildArtifact };
}

module.exports = { createNativeNRenderingPowerStore };
),
        key_version TEXT NOT NULL,
        iv TEXT NOT NULL,
        ciphertext TEXT NOT NULL,
        auth_tag TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(service_id, name)
      );

      CREATE TABLE IF NOT EXISTS n_rp_deployments (
        id UUID PRIMARY KEY,
        service_id UUID NOT NULL REFERENCES n_rp_services(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK (revision > 0),
        idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','building','built','deploying','live','failed','cancelled','superseded','rolled_back')),
        source_revision TEXT,
        artifact_digest TEXT,
        error_code TEXT,
        error_summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(service_id, revision),
        UNIQUE(service_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_deployments_service_created
        ON n_rp_deployments(service_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_n_rp_deployments_queue
        ON n_rp_deployments(status, created_at) WHERE status = 'queued';

      CREATE TABLE IF NOT EXISTS n_rp_deployment_events (
        id BIGSERIAL PRIMARY KEY,
        deployment_id UUID NOT NULL REFERENCES n_rp_deployments(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        event_type TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_deployment_events_deployment
        ON n_rp_deployment_events(deployment_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_builds (
        id UUID PRIMARY KEY,
        deployment_id UUID NOT NULL UNIQUE REFERENCES n_rp_deployments(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','building','succeeded','failed','cancelled')),
        source_revision TEXT,
        spec_snapshot JSONB NOT NULL,
        builder_provider_id TEXT,
        artifact_digest TEXT CHECK (artifact_digest IS NULL OR artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
        artifact_reference TEXT,
        sbom_digest TEXT CHECK (sbom_digest IS NULL OR sbom_digest ~ '^sha256:[a-f0-9]{64}$'),
        provenance JSONB,
        error_code TEXT,
        error_summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_builds_queue
        ON n_rp_builds(status, created_at) WHERE status='queued';

      CREATE TABLE IF NOT EXISTS n_rp_build_events (
        id BIGSERIAL PRIMARY KEY,
        build_id UUID NOT NULL REFERENCES n_rp_builds(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        event_type TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_build_events_build
        ON n_rp_build_events(build_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_releases (
        id UUID PRIMARY KEY,
        deployment_id UUID NOT NULL UNIQUE REFERENCES n_rp_deployments(id) ON DELETE CASCADE,
        service_id UUID NOT NULL REFERENCES n_rp_services(id) ON DELETE CASCADE,
        artifact_digest TEXT NOT NULL CHECK (artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
        status TEXT NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','starting','healthy','unhealthy','failed','stopped','rolled_back')),
        runtime_provider_id TEXT,
        endpoint TEXT,
        health_check_path TEXT,
        health_check_result JSONB,
        error_code TEXT,
        error_summary TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ready_at TIMESTAMPTZ,
        stopped_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_releases_service_created
        ON n_rp_releases(service_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS n_rp_release_events (
        id BIGSERIAL PRIMARY KEY,
        release_id UUID NOT NULL REFERENCES n_rp_releases(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        event_type TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_release_events_release
        ON n_rp_release_events(release_id, created_at);

      CREATE TABLE IF NOT EXISTS n_rp_audit_events (
        id BIGSERIAL PRIMARY KEY,
        owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id UUID REFERENCES n_rp_projects(id) ON DELETE SET NULL,
        resource_type TEXT NOT NULL,
        resource_id UUID,
        action TEXT NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_n_rp_audit_owner_created
        ON n_rp_audit_events(owner_user_id, created_at DESC);
    `);
  }

  async function withTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  function ownerId(value) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) throw Object.assign(new Error("Authenticated owner identity is invalid."), { status: 401, code: "N_RP_INVALID_OWNER" });
    return parsed;
  }

  async function createProject(userId, input) {
    const owner = ownerId(userId);
    const slug = String(input?.slug || "").trim().toLowerCase();
    const name = String(input?.name || "").trim();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug) || !name || name.length > 120) {
      throw Object.assign(new Error("Project requires a valid slug and a name of 1-120 characters."), { status: 400, code: "N_RP_INVALID_PROJECT" });
    }
    const id = randomUUID();
    return withTransaction(async client => {
      const result = await client.query(
        "INSERT INTO n_rp_projects(id, owner_user_id, slug, name) VALUES($1,$2,$3,$4) RETURNING id, slug, name, created_at",
        [id, owner, slug, name]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action) VALUES($1,$2,'project',$2,'project.created')",
        [owner, id]
      );
      return result.rows[0];
    });
  }

  async function listProjects(userId) {
    const result = await pool.query(
      "SELECT id, slug, name, created_at, updated_at FROM n_rp_projects WHERE owner_user_id=$1 ORDER BY created_at DESC",
      [ownerId(userId)]
    );
    return result.rows;
  }

  async function createEnvironment(userId, projectId, input) {
    const owner = ownerId(userId);
    const name = String(input?.name || "").trim().toLowerCase();
    if (!/^(production|staging|development|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/.test(name)) {
      throw Object.assign(new Error("Environment name is invalid."), { status: 400, code: "N_RP_INVALID_ENVIRONMENT" });
    }
    return withTransaction(async client => {
      const project = await client.query("SELECT id FROM n_rp_projects WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [projectId, owner]);
      if (!project.rowCount) throw Object.assign(new Error("Project not found."), { status: 404, code: "N_RP_PROJECT_NOT_FOUND" });
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_environments(id, project_id, name) VALUES($1,$2,$3) RETURNING id, project_id, name, created_at",
        [id, projectId, name]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action) VALUES($1,$2,'environment',$3,'environment.created')",
        [owner, projectId, id]
      );
      return result.rows[0];
    });
  }

  async function listEnvironments(userId, projectId) {
    const result = await pool.query(
      "SELECT e.id, e.project_id, e.name, e.created_at FROM n_rp_environments e JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND p.id=$2 ORDER BY e.created_at",
      [ownerId(userId), projectId]
    );
    return result.rows;
  }

  async function createService(userId, environmentId, normalizedSpec) {
    const owner = ownerId(userId);
    return withTransaction(async client => {
      const env = await client.query(
        "SELECT e.id, p.id AS project_id FROM n_rp_environments e JOIN n_rp_projects p ON p.id=e.project_id WHERE e.id=$1 AND p.owner_user_id=$2 FOR UPDATE",
        [environmentId, owner]
      );
      if (!env.rowCount) throw Object.assign(new Error("Environment not found."), { status: 404, code: "N_RP_ENVIRONMENT_NOT_FOUND" });
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_services(id, environment_id, name, service_type, runtime, spec) VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING id, environment_id, name, service_type, runtime, lifecycle_state, created_at",
        [id, environmentId, normalizedSpec.name, normalizedSpec.type, normalizedSpec.runtime, JSON.stringify(normalizedSpec)]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'service',$3,'service.spec_saved',$4::jsonb)",
        [owner, env.rows[0].project_id, id, JSON.stringify({ executionStarted: false, provisioningStarted: false })]
      );
      return result.rows[0];
    });
  }

  async function listServices(userId, environmentId) {
    const result = await pool.query(
      "SELECT s.id, s.environment_id, s.name, s.service_type, s.runtime, s.spec, s.lifecycle_state, s.created_at, s.updated_at FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND e.id=$2 ORDER BY s.created_at DESC",
      [ownerId(userId), environmentId]
    );
    return result.rows;
  }

  async function createDeployment(userId, serviceId, idempotencyKey, sourceRevision = null) {
    const owner = ownerId(userId);
    const key = String(idempotencyKey || "").trim();
    if (key.length < 8 || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
      throw Object.assign(new Error("A valid idempotency key (8-128 safe characters) is required."), { status: 400, code: "N_RP_INVALID_IDEMPOTENCY_KEY" });
    }
    if (sourceRevision !== null && (typeof sourceRevision !== "string" || sourceRevision.length > 128 || !/^[A-Za-z0-9._/-]+$/.test(sourceRevision))) {
      throw Object.assign(new Error("Source revision must be a safe identifier of at most 128 characters."), { status: 400, code: "N_RP_INVALID_SOURCE_REVISION" });
    }
    return withTransaction(async client => {
      const service = await client.query(
        "SELECT s.id, s.environment_id, s.spec, p.id AS project_id FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1 AND p.owner_user_id=$2 FOR UPDATE OF s",
        [serviceId, owner]
      );
      if (!service.rowCount) throw Object.assign(new Error("Service not found."), { status: 404, code: "N_RP_SERVICE_NOT_FOUND" });
      const existing = await client.query(
        "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.artifact_digest, d.created_at, d.updated_at, b.id AS build_id, b.status AS build_status FROM n_rp_deployments d LEFT JOIN n_rp_builds b ON b.deployment_id=d.id WHERE d.service_id=$1 AND d.idempotency_key=$2",
        [serviceId, key]
      );
      if (existing.rowCount) return { ...existing.rows[0], idempotentReplay: true };
      const revisionResult = await client.query("SELECT COALESCE(MAX(revision),0)+1 AS revision FROM n_rp_deployments WHERE service_id=$1", [serviceId]);
      const revision = Number(revisionResult.rows[0].revision);
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_deployments(id, service_id, revision, idempotency_key, source_revision) VALUES($1,$2,$3,$4,$5) RETURNING id, service_id, revision, status, source_revision, artifact_digest, created_at, updated_at",
        [id, serviceId, revision, key, sourceRevision]
      );
      const buildId = randomUUID();
      await client.query(
        "INSERT INTO n_rp_builds(id, deployment_id, source_revision, spec_snapshot) VALUES($1,$2,$3,$4::jsonb)",
        [buildId, id, sourceRevision, JSON.stringify(service.rows[0].spec)]
      );
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','build.queued',$2::jsonb)",
        [buildId, JSON.stringify({ executionStarted: false, sourceCheckoutStarted: false })]
      );
      await client.query("UPDATE n_rp_services SET lifecycle_state='queued', updated_at=CURRENT_TIMESTAMP WHERE id=$1", [serviceId]);
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','deployment.queued',$2::jsonb)",
        [id, JSON.stringify({ executionStarted: false, provisioningStarted: false })]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'deployment',$3,'deployment.queued',$4::jsonb)",
        [owner, service.rows[0].project_id, id, JSON.stringify({ serviceId, revision, executionStarted: false })]
      );
      return { ...result.rows[0], build_id: buildId, build_status: "queued", idempotentReplay: false };
    });
  }

  async function listDeployments(userId, serviceId) {
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.artifact_digest, d.error_code, d.error_summary, d.created_at, d.updated_at FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND s.id=$2 ORDER BY d.revision DESC",
      [ownerId(userId), serviceId]
    );
    return result.rows;
  }

  async function getDeployment(userId, deploymentId) {
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.artifact_digest, d.error_code, d.error_summary, d.created_at, d.updated_at FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [ownerId(userId), deploymentId]
    );
    return result.rows[0] || null;
  }

  async function transitionDeployment(deploymentId, expectedStatus, nextStatus, metadata = {}) {
    const { canTransitionDeployment } = require("./n-rendering-power-contracts");
    if (!canTransitionDeployment(expectedStatus, nextStatus)) {
      throw Object.assign(new Error("Deployment state transition is not allowed."), { status: 409, code: "N_RP_INVALID_DEPLOYMENT_TRANSITION" });
    }
    return withTransaction(async client => {
      if (nextStatus === "deploying") {
        const newer = await client.query(
          "SELECT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$1) AS has_newer",
          [deploymentId]
        );
        if (newer.rows[0]?.has_newer) throw Object.assign(new Error("A newer deployment exists; this revision cannot be promoted."), { status: 409, code: "N_RP_DEPLOYMENT_SUPERSEDED" });
      }
      const updated = await client.query(
        "UPDATE n_rp_deployments SET status=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, service_id, revision, status, updated_at",
        [deploymentId, expectedStatus, nextStatus]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Deployment state changed or does not exist."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
      const safeMetadata = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [deploymentId, expectedStatus, nextStatus, `deployment.${nextStatus}`, JSON.stringify(safeMetadata)]
      );
      if (nextStatus === "deploying") {
        const build = await client.query(
          "SELECT d.artifact_digest, s.spec FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id WHERE d.id=$1 FOR UPDATE OF d",
          [deploymentId]
        );
        const digest = build.rows[0]?.artifact_digest;
        if (!/^sha256:[a-f0-9]{64}$/.test(String(digest || ""))) {
          throw Object.assign(new Error("A digest-verified build artifact is required before creating a runtime release."), { status: 409, code: "N_RP_BUILD_ARTIFACT_REQUIRED" });
        }
        const releaseId = randomUUID();
        const healthCheckPath = typeof build.rows[0].spec?.healthCheckPath === "string" ? build.rows[0].spec.healthCheckPath : null;
        await client.query(
          "INSERT INTO n_rp_releases(id, deployment_id, service_id, artifact_digest, health_check_path) VALUES($1,$2,$3,$4,$5)",
          [releaseId, deploymentId, updated.rows[0].service_id, digest, healthCheckPath]
        );
        await client.query(
          "INSERT INTO n_rp_release_events(release_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','release.queued',$2::jsonb)",
          [releaseId, JSON.stringify({ executionStarted: false, runtimeProvisioningStarted: false })]
        );
      }
      const serviceState = ({ queued: "queued", building: "building", built: "built", deploying: "deploying", live: "live", failed: "failed", cancelled: "stopped" })[nextStatus];
      if (serviceState) {
        await client.query("UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)", [updated.rows[0].service_id, serviceState, deploymentId]);
      }
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) SELECT p.owner_user_id, p.id, 'deployment', $1, $2, $3::jsonb FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE d.id=$1",
        [deploymentId, `deployment.${nextStatus}`, JSON.stringify({ from: expectedStatus, to: nextStatus })]
      );
      return updated.rows[0];
    });
  }

  async function listDeploymentEvents(userId, deploymentId) {
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_deployment_events ev JOIN n_rp_deployments d ON d.id=ev.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [ownerId(userId), deploymentId]
    );
    return result.rows;
  }



  async function getRelease(userId, deploymentId) {
    const result = await pool.query(
      "SELECT r.id, r.deployment_id, r.service_id, r.artifact_digest, r.status, r.runtime_provider_id, r.endpoint, r.health_check_path, r.health_check_result, r.error_code, r.error_summary, r.created_at, r.updated_at, r.ready_at, r.stopped_at FROM n_rp_releases r JOIN n_rp_deployments d ON d.id=r.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [ownerId(userId), deploymentId]
    );
    return result.rows[0] || null;
  }

  async function listReleaseEvents(userId, deploymentId) {
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_release_events ev JOIN n_rp_releases r ON r.id=ev.release_id JOIN n_rp_deployments d ON d.id=r.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [ownerId(userId), deploymentId]
    );
    return result.rows;
  }


  async function transitionRelease(releaseId, expectedStatus, nextStatus, metadata = {}) {
    const allowed = {
      queued: ["starting", "failed", "stopped"],
      starting: ["healthy", "unhealthy", "failed", "stopped"],
      unhealthy: ["starting", "failed", "stopped"],
      healthy: ["unhealthy", "stopped"]
    };
    if (!allowed[expectedStatus]?.includes(nextStatus)) {
      throw Object.assign(new Error("Runtime release state transition is not allowed."), { status: 409, code: "N_RP_INVALID_RELEASE_TRANSITION" });
    }
    const input = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
    const providerId = input.runtimeProviderId == null ? null : String(input.runtimeProviderId);
    const endpoint = input.endpoint == null ? null : String(input.endpoint);
    if (nextStatus === "starting" && (!providerId || !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(providerId))) {
      throw Object.assign(new Error("Starting a release requires a valid registered runtime provider identifier."), { status: 400, code: "N_RP_INVALID_RUNTIME_PROVIDER" });
    }
    if (endpoint !== null) {
      let parsed;
      try { parsed = new URL(endpoint); } catch { parsed = null; }
      if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw Object.assign(new Error("Runtime endpoint must be a credential-free HTTP(S) URL without query or fragment."), { status: 400, code: "N_RP_INVALID_RUNTIME_ENDPOINT" });
      }
    }
    let health = null;
    if (nextStatus === "healthy" || nextStatus === "unhealthy") {
      const rawHealth = input.healthCheck;
      const allowedHealthKeys = new Set(["healthy", "statusCode", "latencyMs", "checkedAt"]);
      if (!rawHealth || typeof rawHealth !== "object" || Array.isArray(rawHealth) ||
          Object.keys(rawHealth).some(key => !allowedHealthKeys.has(key)) || typeof rawHealth.healthy !== "boolean" ||
          (rawHealth.statusCode !== undefined && (!Number.isInteger(rawHealth.statusCode) || rawHealth.statusCode < 100 || rawHealth.statusCode > 599)) ||
          (rawHealth.latencyMs !== undefined && (!Number.isFinite(rawHealth.latencyMs) || rawHealth.latencyMs < 0 || rawHealth.latencyMs > 600000)) ||
          (rawHealth.checkedAt !== undefined && (typeof rawHealth.checkedAt !== "string" || Number.isNaN(Date.parse(rawHealth.checkedAt))))) {
        throw Object.assign(new Error("A release health transition requires a valid structured health-check result without extra fields."), { status: 400, code: "N_RP_INVALID_HEALTH_RESULT" });
      }
      health = {
        healthy: rawHealth.healthy,
        ...(rawHealth.statusCode !== undefined ? { statusCode: rawHealth.statusCode } : {}),
        ...(rawHealth.latencyMs !== undefined ? { latencyMs: rawHealth.latencyMs } : {}),
        ...(rawHealth.checkedAt !== undefined ? { checkedAt: rawHealth.checkedAt } : {})
      };
      if ((nextStatus === "healthy") !== health.healthy) {
        throw Object.assign(new Error("Health result does not match requested release state."), { status: 400, code: "N_RP_HEALTH_STATE_MISMATCH" });
      }
    }
    if (input.reason !== undefined && (typeof input.reason !== "string" || input.reason.length > 200 || /token|password|secret|credential|api.?key/i.test(input.reason))) {
      throw Object.assign(new Error("Release reason must be short and must not contain secret-like content."), { status: 400, code: "N_RP_INVALID_RELEASE_REASON" });
    }
    return withTransaction(async client => {
      const updated = await client.query(
        "UPDATE n_rp_releases SET status=$3, runtime_provider_id=COALESCE($4,runtime_provider_id), endpoint=COALESCE($5,endpoint), health_check_result=COALESCE($6::jsonb,health_check_result), ready_at=CASE WHEN $3='healthy' THEN CURRENT_TIMESTAMP ELSE ready_at END, stopped_at=CASE WHEN $3='stopped' THEN CURRENT_TIMESTAMP ELSE stopped_at END, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, deployment_id, service_id, status, runtime_provider_id, endpoint, health_check_result",
        [releaseId, expectedStatus, nextStatus, providerId, endpoint, health ? JSON.stringify(health) : null]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Release state changed or does not exist."), { status: 409, code: "N_RP_RELEASE_STATE_CONFLICT" });
      const eventMetadata = {
        runtimeProviderId: providerId,
        endpoint,
        healthCheck: health,
        reason: typeof input.reason === "string" ? input.reason.slice(0, 200) : undefined
      };
      await client.query(
        "INSERT INTO n_rp_release_events(release_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [releaseId, expectedStatus, nextStatus, `release.${nextStatus}`, JSON.stringify(eventMetadata)]
      );
      if (nextStatus === "healthy" || nextStatus === "failed") {
        const deploymentStatus = nextStatus === "healthy" ? "live" : "failed";
        const deployment = await client.query(
          "UPDATE n_rp_deployments SET status=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='deploying' RETURNING id, service_id",
          [updated.rows[0].deployment_id, deploymentStatus]
        );
        if (!deployment.rowCount) throw Object.assign(new Error("Deployment is not awaiting runtime health promotion."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
        await client.query(
          "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'deploying',$2,$3,$4::jsonb)",
          [updated.rows[0].deployment_id, deploymentStatus, `deployment.${deploymentStatus}`, JSON.stringify({ releaseId })]
        );
        await client.query(
          "UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)",
          [deployment.rows[0].service_id, deploymentStatus, updated.rows[0].deployment_id]
        );
      }
      return updated.rows[0];
    });
  }

  async function getBuild(userId, deploymentId) {
    const result = await pool.query(
      "SELECT b.id, b.deployment_id, b.status, b.source_revision, b.builder_provider_id, b.artifact_digest, b.artifact_reference, b.sbom_digest, b.provenance, b.error_code, b.error_summary, b.created_at, b.updated_at FROM n_rp_builds b JOIN n_rp_deployments d ON d.id=b.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [ownerId(userId), deploymentId]
    );
    return result.rows[0] || null;
  }

  async function listQueuedBuilds(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20));
    const result = await pool.query(
      "SELECT b.id, b.deployment_id, b.status, b.source_revision, b.spec_snapshot, d.service_id FROM n_rp_builds b JOIN n_rp_deployments d ON d.id=b.deployment_id WHERE b.status='queued' ORDER BY b.created_at, b.id LIMIT $1",
      [safeLimit]
    );
    return result.rows;
  }

  async function listBuildEvents(userId, deploymentId) {
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_build_events ev JOIN n_rp_builds b ON b.id=ev.build_id JOIN n_rp_deployments d ON d.id=b.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [ownerId(userId), deploymentId]
    );
    return result.rows;
  }

  async function transitionBuild(buildId, expectedStatus, nextStatus, metadata = {}) {
    const allowed = { queued: ["building", "failed", "cancelled"], building: ["succeeded", "failed", "cancelled"], succeeded: [], failed: [], cancelled: [] };
    if (!allowed[expectedStatus]?.includes(nextStatus)) {
      throw Object.assign(new Error("Build state transition is not allowed."), { status: 409, code: "N_RP_INVALID_BUILD_TRANSITION" });
    }
    return withTransaction(async client => {
      const updated = await client.query(
        "UPDATE n_rp_builds SET status=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, deployment_id, status, source_revision, updated_at",
        [buildId, expectedStatus, nextStatus]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Build state changed or does not exist."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      const safeMetadata = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {};
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [buildId, expectedStatus, nextStatus, `build.${nextStatus}`, JSON.stringify(safeMetadata)]
      );
      const deploymentState = ({ building: "building", failed: "failed", cancelled: "cancelled" })[nextStatus];
      if (deploymentState) {
        const deployment = await client.query(
          "UPDATE n_rp_deployments SET status=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status IN ('queued','building') RETURNING id, service_id",
          [updated.rows[0].deployment_id, deploymentState]
        );
        if (!deployment.rowCount) throw Object.assign(new Error("Deployment is not in a build-compatible state."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
        await client.query(
          "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
          [updated.rows[0].deployment_id, expectedStatus === "queued" ? "queued" : "building", deploymentState, `deployment.${deploymentState}`, JSON.stringify({ source: "native-build-controller" })]
        );
        const serviceState = deploymentState === "cancelled" ? "stopped" : deploymentState;
        await client.query("UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)", [deployment.rows[0].service_id, serviceState, updated.rows[0].deployment_id]);
      }
      return updated.rows[0];
    });
  }

  async function recordBuildArtifact(buildId, artifact) {
    const digest = String(artifact?.digest || "");
    const reference = String(artifact?.reference || "");
    const sbomDigest = artifact?.sbomDigest == null ? null : String(artifact.sbomDigest);
    const builderId = String(artifact?.builderProviderId || "");
    const provenance = artifact?.provenance;
    if (!/^sha256:[a-f0-9]{64}$/.test(digest) ||
        !/^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(reference) || !reference.endsWith("@" + digest) ||
        (sbomDigest !== null && !/^sha256:[a-f0-9]{64}$/.test(sbomDigest)) ||
        !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(builderId) ||
        !provenance || typeof provenance !== "object" || Array.isArray(provenance) || provenance.builderId !== builderId || JSON.stringify(provenance).length > 32768 || /secret|token|password|credential|api.?key|private.?key/i.test(JSON.stringify(provenance))) {
      throw Object.assign(new Error("Build artifact must include verified SHA-256 digest, immutable OCI reference, builder identity and provenance."), { status: 400, code: "N_RP_INVALID_BUILD_ARTIFACT" });
    }
    return withTransaction(async client => {
      const current = await client.query("SELECT source_revision FROM n_rp_builds WHERE id=$1 AND status='building' FOR UPDATE", [buildId]);
      if (!current.rowCount) throw Object.assign(new Error("Build must be in building state before an artifact can be recorded."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      if (provenance.sourceRevision !== undefined && provenance.sourceRevision !== current.rows[0].source_revision) {
        throw Object.assign(new Error("Build provenance source revision does not match the queued source revision."), { status: 400, code: "N_RP_BUILD_PROVENANCE_MISMATCH" });
      }
      const updated = await client.query(
        "UPDATE n_rp_builds SET status='succeeded', builder_provider_id=$2, artifact_digest=$3, artifact_reference=$4, sbom_digest=$5, provenance=$6::jsonb, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='building' RETURNING id, deployment_id, status, artifact_digest, artifact_reference, sbom_digest",
        [buildId, builderId, digest, reference, sbomDigest, JSON.stringify(provenance)]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Build must be in building state before an artifact can be recorded."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,'building','succeeded','build.artifact_recorded',$2::jsonb)",
        [buildId, JSON.stringify({ builderProviderId: builderId, artifactDigest: digest, sbomDigest })]
      );
      const deployment = await client.query(
        "UPDATE n_rp_deployments SET status='built', artifact_digest=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='building' RETURNING id, service_id",
        [updated.rows[0].deployment_id, digest]
      );
      if (!deployment.rowCount) throw Object.assign(new Error("Deployment must be building before build artifacts can be attached."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'building','built','deployment.build_completed',$2::jsonb)",
        [updated.rows[0].deployment_id, JSON.stringify({ artifactDigest: digest })]
      );
      await client.query("UPDATE n_rp_services SET lifecycle_state='built', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$2)", [deployment.rows[0].service_id, updated.rows[0].deployment_id]);
      return updated.rows[0];
    });
  }

  async function listQueuedDeployments(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20));
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, s.spec, s.service_type, s.runtime, s.name AS service_name FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id WHERE d.status='queued' ORDER BY d.created_at, d.id LIMIT $1",
      [safeLimit]
    );
    return result.rows;
  }

  return { ensureSchema, createProject, listProjects, createEnvironment, listEnvironments, createService, listServices, createDeployment, listDeployments, getDeployment, transitionDeployment, listDeploymentEvents, listQueuedDeployments, getBuild, listQueuedBuilds, listBuildEvents, getRelease, listReleaseEvents, transitionRelease, transitionBuild, recordBuildArtifact };
}

module.exports = { createNativeNRenderingPowerStore };
