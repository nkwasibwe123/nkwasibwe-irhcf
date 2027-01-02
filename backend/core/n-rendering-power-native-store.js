"use strict";

const { randomUUID } = require("node:crypto");
const { createNativeBuildLeaseController } = require("./n-rendering-power-build-lease");
const { createNativeSecretVault } = require("./n-rendering-power-secret-vault");
const { isNativeRuntimeHealthAttestation, consumeNativeRuntimeHealthAttestation, isConsumedNativeRuntimeHealthAttestation } = require("./n-rendering-power-native-providers");
const { DEFAULT_OWNER_RESOURCE_QUOTAS, sumUsage, evaluateOwnerResourceQuota } = require("./n-rendering-power-resource-quotas");

function isPlainDataRecord(value, allowedKeys, requiredKeys = []) {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    if (Object.getOwnPropertySymbols(value).length) return false;
    const keys = Object.getOwnPropertyNames(value);
    if ((allowedKeys && keys.some(key => !allowedKeys.includes(key))) || requiredKeys.some(key => !keys.includes(key))) return false;
    return keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return !!descriptor && Object.prototype.hasOwnProperty.call(descriptor, "value");
    });
  } catch {
    return false;
  }
}

function cloneSafeJsonData(value, depth = 0, seen = new Set()) {
  if (depth > 8) throw Object.assign(new Error("Metadata nesting exceeds the supported depth."), { status: 400, code: "N_RP_INVALID_DEPLOYMENT_EVENT_METADATA" });
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.length > 2048 || /(?:bearer\s+|password\s*[:=]|token\s*[:=]|api[_-]?key\s*[:=]|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(value)) {
      throw Object.assign(new Error("Metadata contains an unsafe string value."), { status: 400, code: "N_RP_INVALID_DEPLOYMENT_EVENT_METADATA" });
    }
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!value || typeof value !== "object" || seen.has(value)) {
    throw Object.assign(new Error("Metadata must contain only finite JSON data without cycles."), { status: 400, code: "N_RP_INVALID_DEPLOYMENT_EVENT_METADATA" });
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const keys = Object.keys(value);
      if (Object.getOwnPropertySymbols(value).length || keys.length !== value.length ||
          keys.some((key, index) => key !== String(index))) {
        throw new Error("Sparse arrays and extra array properties are not supported.");
      }
      const result = [];
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value")) throw new Error("Metadata accessors are not supported.");
        result.push(cloneSafeJsonData(descriptor.value, depth + 1, seen));
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("Metadata objects must be plain records.");
    if (Object.getOwnPropertySymbols(value).length) throw new Error("Metadata symbol properties are not supported.");
    const result = Object.create(null);
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > 64) throw new Error("Metadata has too many fields.");
    for (const key of keys) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") throw new Error("Metadata contains a forbidden key.");
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value")) throw new Error("Metadata accessors are not supported.");
      result[key] = cloneSafeJsonData(descriptor.value, depth + 1, seen);
    }
    return result;
  } catch (error) {
    if (error.code) throw error;
    throw Object.assign(new Error(error.message || "Metadata is not safe JSON data."), { status: 400, code: "N_RP_INVALID_DEPLOYMENT_EVENT_METADATA" });
  } finally {
    seen.delete(value);
  }
}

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

  const buildLeases = options.buildLeaseController || createNativeBuildLeaseController(pool, options.buildLease || {});
  const verifyBuildProvenance = options.verifyBuildProvenance;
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
        name TEXT NOT NULL CHECK (name ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
        service_type TEXT NOT NULL CHECK (service_type IN ('web','private','static','worker','cron','workflow')),
        runtime TEXT NOT NULL CHECK (runtime IN ('docker','node','python','ruby','go','rust','elixir','static')),
        spec JSONB NOT NULL,
        lifecycle_state TEXT NOT NULL DEFAULT 'spec_saved'
          CHECK (lifecycle_state IN ('spec_saved','queued','building','built','deploying','live','failed','stopped')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(environment_id, name)
      );
      ALTER TABLE n_rp_services DROP CONSTRAINT IF EXISTS n_rp_services_service_type_check;
      ALTER TABLE n_rp_services ADD CONSTRAINT n_rp_services_service_type_check
        CHECK (service_type IN ('web','private','static','worker','cron','workflow'));
      ALTER TABLE n_rp_services DROP CONSTRAINT IF EXISTS n_rp_services_runtime_check;
      ALTER TABLE n_rp_services ADD CONSTRAINT n_rp_services_runtime_check
        CHECK (runtime IN ('docker','node','python','ruby','go','rust','elixir','static'));
      CREATE INDEX IF NOT EXISTS idx_n_rp_services_environment
        ON n_rp_services(environment_id, created_at DESC);

      ALTER TABLE n_rp_services
        ADD COLUMN IF NOT EXISTS spec_version INTEGER NOT NULL DEFAULT 1;
      CREATE TABLE IF NOT EXISTS n_rp_service_spec_revisions (
        service_id UUID NOT NULL REFERENCES n_rp_services(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK (version > 0),
        spec JSONB NOT NULL,
        created_by INTEGER NOT NULL REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(service_id, version)
      );
      INSERT INTO n_rp_service_spec_revisions(service_id, version, spec, created_by)
        SELECT s.id, s.spec_version, s.spec, p.owner_user_id
        FROM n_rp_services s
        JOIN n_rp_environments e ON e.id=s.environment_id
        JOIN n_rp_projects p ON p.id=e.project_id
        WHERE NOT EXISTS (
          SELECT 1 FROM n_rp_service_spec_revisions r
          WHERE r.service_id=s.id AND r.version=s.spec_version
        );

      CREATE TABLE IF NOT EXISTS n_rp_service_secrets (
        service_id UUID NOT NULL REFERENCES n_rp_services(id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (name ~ '^[A-Z][A-Z0-9_]{0,127}$'),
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
      ALTER TABLE n_rp_deployments
        ADD COLUMN IF NOT EXISTS spec_version_snapshot INTEGER NOT NULL DEFAULT 1 CHECK (spec_version_snapshot > 0);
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
      ALTER TABLE n_rp_builds
        ADD COLUMN IF NOT EXISTS spec_version_snapshot INTEGER NOT NULL DEFAULT 1 CHECK (spec_version_snapshot > 0);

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

      ALTER TABLE n_rp_releases
        ADD COLUMN IF NOT EXISTS rollback_of_deployment_id UUID REFERENCES n_rp_deployments(id);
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

      CREATE TABLE IF NOT EXISTS n_rp_owner_resource_quotas (
        owner_user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        max_services INTEGER NOT NULL DEFAULT 100 CHECK (max_services BETWEEN 1 AND 100),
        max_instances INTEGER NOT NULL DEFAULT 100 CHECK (max_instances BETWEEN 1 AND 100),
        max_cpu_cores NUMERIC(8,2) NOT NULL DEFAULT 64 CHECK (max_cpu_cores > 0 AND max_cpu_cores <= 64),
        max_memory_mib INTEGER NOT NULL DEFAULT 262144 CHECK (max_memory_mib BETWEEN 128 AND 262144),
        max_disk_mib INTEGER NOT NULL DEFAULT 1048576 CHECK (max_disk_mib BETWEEN 128 AND 1048576),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      UPDATE n_rp_owner_resource_quotas SET max_services=LEAST(max_services,100);
      ALTER TABLE n_rp_owner_resource_quotas
        DROP CONSTRAINT IF EXISTS n_rp_owner_resource_quotas_max_services_check;
      ALTER TABLE n_rp_owner_resource_quotas
        ADD CONSTRAINT n_rp_owner_resource_quotas_max_services_check CHECK (max_services BETWEEN 1 AND 100);
    `);
    await buildLeases.ensureSchema();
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
    // Do not coerce arbitrary objects: Number(value) can execute attacker-controlled
    // valueOf/toString hooks before the identity reaches an owner-scoped query.
    const parsed = typeof value === "number"
      ? value
      : (typeof value === "string" && /^[1-9][0-9]{0,15}$/.test(value) ? Number(value) : NaN);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) throw Object.assign(new Error("Authenticated owner identity is invalid."), { status: 401, code: "N_RP_INVALID_OWNER" });
    return parsed;
  }

  async function createProject(userId, input) {
    const owner = ownerId(userId);
    if (!isPlainDataRecord(input, ["slug", "name"], ["slug", "name"])) throw Object.assign(new Error("Project input must be a plain record containing only slug and name."), { status: 400, code: "N_RP_INVALID_PROJECT" });
    if (typeof input.slug !== "string" || typeof input.name !== "string") throw Object.assign(new Error("Project slug and name must be strings."), { status: 400, code: "N_RP_INVALID_PROJECT" });
    const slug = input.slug.trim().toLowerCase();
    const name = input.name.trim();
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

  async function listAuditEvents(userId, projectId, limit = 50, offset = 0) {
    const owner = ownerId(userId);
    const safeProjectId = requireNativeResourceId(projectId, "N_RP_INVALID_PROJECT_ID", "project");
    const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(100, limit)) : 50;
    const safeOffset = Number.isInteger(offset) ? Math.max(0, Math.min(10000, offset)) : 0;
    const result = await pool.query(
      "SELECT a.id, a.resource_type, a.resource_id, a.action, a.metadata, a.created_at FROM n_rp_audit_events a JOIN n_rp_projects p ON p.id=a.project_id WHERE a.owner_user_id=$1 AND p.owner_user_id=$1 AND p.id=$2 ORDER BY a.created_at DESC, a.id DESC LIMIT $3 OFFSET $4",
      [owner, safeProjectId, safeLimit, safeOffset]
    );
    return result.rows;
  }

  async function createEnvironment(userId, projectId, input) {
    const owner = ownerId(userId);
    const safeProjectId = requireNativeResourceId(projectId, "N_RP_INVALID_PROJECT_ID", "project");
    if (!isPlainDataRecord(input, ["name"], ["name"]) || typeof input.name !== "string") throw Object.assign(new Error("Environment input must be a plain record containing a string name."), { status: 400, code: "N_RP_INVALID_ENVIRONMENT" });
    const name = input.name.trim().toLowerCase();
    if (!/^(production|staging|development|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/.test(name)) {
      throw Object.assign(new Error("Environment name is invalid."), { status: 400, code: "N_RP_INVALID_ENVIRONMENT" });
    }
    return withTransaction(async client => {
      const project = await client.query("SELECT id FROM n_rp_projects WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [safeProjectId, owner]);
      if (!project.rowCount) throw Object.assign(new Error("Project not found."), { status: 404, code: "N_RP_PROJECT_NOT_FOUND" });
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_environments(id, project_id, name) VALUES($1,$2,$3) RETURNING id, project_id, name, created_at",
        [id, safeProjectId, name]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action) VALUES($1,$2,'environment',$3,'environment.created')",
        [owner, safeProjectId, id]
      );
      return result.rows[0];
    });
  }

  async function listEnvironments(userId, projectId) {
    const owner = ownerId(userId);
    const safeProjectId = requireNativeResourceId(projectId, "N_RP_INVALID_PROJECT_ID", "project");
    const result = await pool.query(
      "SELECT e.id, e.project_id, e.name, e.created_at FROM n_rp_environments e JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND p.id=$2 ORDER BY e.created_at",
      [owner, safeProjectId]
    );
    return result.rows;
  }

  async function readOwnerResourceQuota(client, owner, { lock = false } = {}) {
    await client.query(
      "INSERT INTO n_rp_owner_resource_quotas(owner_user_id) VALUES($1) ON CONFLICT(owner_user_id) DO NOTHING",
      [owner]
    );
    const quotaResult = await client.query(
      "SELECT max_services, max_instances, max_cpu_cores, max_memory_mib, max_disk_mib FROM n_rp_owner_resource_quotas WHERE owner_user_id=$1" + (lock ? " FOR UPDATE" : ""),
      [owner]
    );
    const row = quotaResult.rows[0] || {};
    return {
      maxServices: Number(row.max_services ?? DEFAULT_OWNER_RESOURCE_QUOTAS.maxServices),
      maxInstances: Number(row.max_instances ?? DEFAULT_OWNER_RESOURCE_QUOTAS.maxInstances),
      maxCpuCores: Number(row.max_cpu_cores ?? DEFAULT_OWNER_RESOURCE_QUOTAS.maxCpuCores),
      maxMemoryMiB: Number(row.max_memory_mib ?? DEFAULT_OWNER_RESOURCE_QUOTAS.maxMemoryMiB),
      maxDiskMiB: Number(row.max_disk_mib ?? DEFAULT_OWNER_RESOURCE_QUOTAS.maxDiskMiB)
    };
  }

  async function assertOwnerResourceQuota(client, owner, candidate, excludeServiceId = null) {
    // Lock one owner-scoped quota row so concurrent service creates/updates cannot
    // both pass against the same stale aggregate usage snapshot.
    const quotas = await readOwnerResourceQuota(client, owner, { lock: true });
    const result = await client.query(
      "SELECT s.id, s.spec FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1",
      [owner]
    );
    const decision = evaluateOwnerResourceQuota({
      services: result.rows || [],
      candidate,
      excludeServiceId,
      quotas
    });
    if (!decision.allowed) {
      throw Object.assign(new Error("Owner aggregate resource quota would be exceeded."), {
        status: 429,
        code: "N_RP_RESOURCE_QUOTA_EXCEEDED",
        details: { current: decision.current, projected: decision.projected, limits: decision.limits, violations: decision.violations }
      });
    }
    return decision;
  }

  async function getOwnerResourceQuota(userId) {
    const owner = ownerId(userId);
    return withTransaction(async client => {
      const quotas = await readOwnerResourceQuota(client, owner, { lock: false });
      const result = await client.query(
        "SELECT s.id, s.spec FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1",
        [owner]
      );
      const usage = sumUsage((result.rows || []).map(row => row.spec));
      return { quotas, usage, remaining: {
        services: Math.max(0, quotas.maxServices - usage.services),
        instances: Math.max(0, quotas.maxInstances - usage.instances),
        cpuCores: Math.max(0, quotas.maxCpuCores - usage.cpuCores),
        memoryMiB: Math.max(0, quotas.maxMemoryMiB - usage.memoryMiB),
        diskMiB: Math.max(0, quotas.maxDiskMiB - usage.diskMiB)
      } };
    });
  }

  async function createService(userId, environmentId, normalizedSpec) {
    const owner = ownerId(userId);
    const safeEnvironmentId = requireNativeResourceId(environmentId, "N_RP_INVALID_ENVIRONMENT_ID", "environment");
    return withTransaction(async client => {
      const env = await client.query(
        "SELECT e.id, p.id AS project_id FROM n_rp_environments e JOIN n_rp_projects p ON p.id=e.project_id WHERE e.id=$1 AND p.owner_user_id=$2 FOR UPDATE",
        [safeEnvironmentId, owner]
      );
      if (!env.rowCount) throw Object.assign(new Error("Environment not found."), { status: 404, code: "N_RP_ENVIRONMENT_NOT_FOUND" });
      await assertOwnerResourceQuota(client, owner, normalizedSpec);
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_services(id, environment_id, name, service_type, runtime, spec) VALUES($1,$2,$3,$4,$5,$6::jsonb) RETURNING id, environment_id, name, service_type, runtime, spec_version, lifecycle_state, created_at",
        [id, safeEnvironmentId, normalizedSpec.name, normalizedSpec.type, normalizedSpec.runtime, JSON.stringify(normalizedSpec)]
      );
      await client.query(
        "INSERT INTO n_rp_service_spec_revisions(service_id, version, spec, created_by) VALUES($1,1,$2::jsonb,$3)",
        [id, JSON.stringify(normalizedSpec), owner]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'service',$3,'service.spec_saved',$4::jsonb)",
        [owner, env.rows[0].project_id, id, JSON.stringify({ executionStarted: false, provisioningStarted: false })]
      );
      return result.rows[0];
    });
  }

  async function getService(userId, serviceId) {
    const owner = ownerId(userId);
    const safeServiceId = requireSecretServiceId(serviceId);
    const result = await pool.query(
      "SELECT s.id, s.environment_id, s.name, s.service_type, s.runtime, s.spec, s.spec_version, s.lifecycle_state, s.created_at, s.updated_at FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND s.id=$2",
      [owner, safeServiceId]
    );
    return result.rows[0] || null;
  }

  async function updateServiceSpec(userId, serviceId, expectedVersion, normalizedSpec) {
    const owner = ownerId(userId);
    const safeServiceId = requireSecretServiceId(serviceId);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      throw Object.assign(new Error("A positive expected spec version is required."), { status: 400, code: "N_RP_INVALID_SPEC_VERSION" });
    }
    return withTransaction(async client => {
      const current = await client.query(
        "SELECT s.id, s.environment_id, s.name, s.service_type, s.runtime, s.spec_version, e.project_id FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1 AND p.owner_user_id=$2 FOR UPDATE OF s",
        [safeServiceId, owner]
      );
      if (!current.rowCount) throw Object.assign(new Error("Service not found."), { status: 404, code: "N_RP_SERVICE_NOT_FOUND" });
      const row = current.rows[0];
      if (row.spec_version !== expectedVersion) {
        throw Object.assign(new Error("Service specification changed; fetch the latest version before retrying."), { status: 409, code: "N_RP_SPEC_VERSION_CONFLICT" });
      }
      if (normalizedSpec.name !== row.name || normalizedSpec.type !== row.service_type || normalizedSpec.runtime !== row.runtime) {
        throw Object.assign(new Error("Service name, type and runtime are immutable after creation; create a new service to change them."), { status: 409, code: "N_RP_SERVICE_IDENTITY_IMMUTABLE" });
      }
      await assertOwnerResourceQuota(client, owner, normalizedSpec, safeServiceId);
      const nextVersion = row.spec_version + 1;
      const updated = await client.query(
        "UPDATE n_rp_services SET spec=$3::jsonb, spec_version=$4, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND spec_version=$2 RETURNING id, environment_id, name, service_type, runtime, spec, spec_version, lifecycle_state, updated_at",
        [safeServiceId, expectedVersion, JSON.stringify(normalizedSpec), nextVersion]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Service specification changed concurrently."), { status: 409, code: "N_RP_SPEC_VERSION_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_service_spec_revisions(service_id, version, spec, created_by) VALUES($1,$2,$3::jsonb,$4)",
        [safeServiceId, nextVersion, JSON.stringify(normalizedSpec), owner]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'service',$3,'service.spec_updated',$4::jsonb)",
        [owner, row.project_id, safeServiceId, JSON.stringify({ fromVersion: expectedVersion, toVersion: nextVersion })]
      );
      return updated.rows[0];
    });
  }

  function requireNativeResourceId(value, code = "N_RP_INVALID_DEPLOYMENT_ID", label = "deployment") {
    if (typeof value !== "string" || value.length < 1 || value.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)) {
      throw Object.assign(new Error(`A valid ${label} identifier is required.`), { status: 400, code });
    }
    return value;
  }
  async function listServiceSpecRevisions(userId, serviceId) {
    const owner = ownerId(userId);
    const safeServiceId = requireSecretServiceId(serviceId);
    const result = await pool.query(
      "SELECT r.version, r.spec, r.created_at FROM n_rp_service_spec_revisions r JOIN n_rp_services s ON s.id=r.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND s.id=$2 ORDER BY r.version DESC",
      [owner, safeServiceId]
    );
    return result.rows;
  }

  async function listServices(userId, environmentId) {
    const owner = ownerId(userId);
    const safeEnvironmentId = requireNativeResourceId(environmentId, "N_RP_INVALID_ENVIRONMENT_ID", "environment");
    const result = await pool.query(
      "SELECT s.id, s.environment_id, s.name, s.service_type, s.runtime, s.spec, s.spec_version, s.lifecycle_state, s.created_at, s.updated_at FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND e.id=$2 ORDER BY s.created_at DESC",
      [owner, safeEnvironmentId]
    );
    return result.rows;
  }

  function requireSecretServiceId(serviceId) {
    if (typeof serviceId !== "string" || serviceId.length < 1 || serviceId.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(serviceId)) {
      throw Object.assign(new Error("A valid service identifier is required."), { status: 400, code: "N_RP_INVALID_SERVICE_ID" });
    }
    return serviceId;
  }

  function requireSecretName(name) {
    if (typeof name !== "string" || !/^[A-Z][A-Z0-9_]{0,127}$/.test(name)) {
      throw Object.assign(new Error("Secret names must use uppercase letters, digits and underscores."), { status: 400, code: "N_RP_INVALID_SECRET_NAME" });
    }
    return name;
  }

  function requireSecretValue(value) {
    if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value, "utf8") > 65536 || value.includes("\0")) {
      throw Object.assign(new Error("Secret values must be non-empty strings of at most 64 KiB without NUL bytes."), { status: 400, code: "N_RP_INVALID_SECRET_VALUE" });
    }
    return value;
  }

  async function putServiceSecret(userId, serviceId, name, value) {
    const owner = ownerId(userId);
    const safeServiceId = requireSecretServiceId(serviceId);
    const secretName = requireSecretName(name);
    const secretValue = requireSecretValue(value);
    const vault = getSecretVault();
    const encrypted = vault.encrypt({ serviceId: safeServiceId, name: secretName, value: secretValue });
    return withTransaction(async client => {
      const service = await client.query(
        "SELECT s.id, p.id AS project_id FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1 AND p.owner_user_id=$2 FOR UPDATE OF s",
        [safeServiceId, owner]
      );
      if (!service.rowCount) throw Object.assign(new Error("Service not found."), { status: 404, code: "N_RP_SERVICE_NOT_FOUND" });
      const result = await client.query(
        "INSERT INTO n_rp_service_secrets(service_id, name, key_version, iv, ciphertext, auth_tag) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(service_id,name) DO UPDATE SET key_version=EXCLUDED.key_version, iv=EXCLUDED.iv, ciphertext=EXCLUDED.ciphertext, auth_tag=EXCLUDED.auth_tag, updated_at=CURRENT_TIMESTAMP RETURNING name, updated_at",
        [safeServiceId, secretName, encrypted.keyVersion, encrypted.iv, encrypted.ciphertext, encrypted.authTag]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'service_secret',$3,'secret.updated',$4::jsonb)",
        [owner, service.rows[0].project_id, safeServiceId, JSON.stringify({ name: secretName, keyVersion: encrypted.keyVersion })]
      );
      return result.rows[0];
    });
  }

  async function listServiceSecretNames(userId, serviceId) {
    const safeServiceId = requireSecretServiceId(serviceId);
    const result = await pool.query(
      "SELECT sec.name, sec.created_at, sec.updated_at FROM n_rp_service_secrets sec JOIN n_rp_services s ON s.id=sec.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND s.id=$2 ORDER BY sec.name",
      [ownerId(userId), safeServiceId]
    );
    return result.rows;
  }

  async function deleteServiceSecret(userId, serviceId, name) {
    const owner = ownerId(userId);
    const safeServiceId = requireSecretServiceId(serviceId);
    const secretName = requireSecretName(name);
    return withTransaction(async client => {
      const result = await client.query(
        "DELETE FROM n_rp_service_secrets sec USING n_rp_services s, n_rp_environments e, n_rp_projects p WHERE sec.service_id=s.id AND s.id=$1 AND sec.name=$2 AND e.id=s.environment_id AND p.id=e.project_id AND p.owner_user_id=$3 RETURNING sec.name",
        [safeServiceId, secretName, owner]
      );
      if (!result.rowCount) throw Object.assign(new Error("Secret not found."), { status: 404, code: "N_RP_SECRET_NOT_FOUND" });
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) SELECT p.owner_user_id, p.id, 'service_secret', $1, 'secret.deleted', $2::jsonb FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1",
        [safeServiceId, JSON.stringify({ name: secretName })]
      );
      return { name: secretName, deleted: true };
    });
  }

  async function getServiceSecretsForExecution(serviceId) {
    const safeServiceId = requireSecretServiceId(serviceId);
    const vault = getSecretVault();
    const result = await pool.query(
      "SELECT name, key_version, iv, ciphertext, auth_tag FROM n_rp_service_secrets WHERE service_id=$1 ORDER BY name",
      [safeServiceId]
    );
    const secrets = {};
    for (const row of result.rows) {
      secrets[row.name] = vault.decrypt({
        serviceId: safeServiceId,
        name: row.name,
        encrypted: { keyVersion: row.key_version, iv: row.iv, ciphertext: row.ciphertext, authTag: row.auth_tag }
      });
    }
    return secrets;
  }


  async function createDeployment(userId, serviceId, idempotencyKey, sourceRevision = null) {
    const owner = ownerId(userId);
    const safeServiceId = requireSecretServiceId(serviceId);
    if (typeof idempotencyKey !== "string") {
      throw Object.assign(new Error("A valid idempotency key (8-128 safe characters) is required."), { status: 400, code: "N_RP_INVALID_IDEMPOTENCY_KEY" });
    }
    const key = idempotencyKey.trim();
    if (key.length < 8 || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
      throw Object.assign(new Error("A valid idempotency key (8-128 safe characters) is required."), { status: 400, code: "N_RP_INVALID_IDEMPOTENCY_KEY" });
    }
    if (sourceRevision !== null && (typeof sourceRevision !== "string" || sourceRevision.length > 128 || !/^[A-Za-z0-9._/-]+$/.test(sourceRevision))) {
      throw Object.assign(new Error("Source revision must be a safe identifier of at most 128 characters."), { status: 400, code: "N_RP_INVALID_SOURCE_REVISION" });
    }
    return withTransaction(async client => {
      const service = await client.query(
        "SELECT s.id, s.environment_id, s.spec, s.spec_version, p.id AS project_id FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1 AND p.owner_user_id=$2 FOR UPDATE OF s",
        [safeServiceId, owner]
      );
      if (!service.rowCount) throw Object.assign(new Error("Service not found."), { status: 404, code: "N_RP_SERVICE_NOT_FOUND" });
      const existing = await client.query(
        "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.spec_version_snapshot, d.artifact_digest, d.created_at, d.updated_at, b.id AS build_id, b.status AS build_status FROM n_rp_deployments d LEFT JOIN n_rp_builds b ON b.deployment_id=d.id WHERE d.service_id=$1 AND d.idempotency_key=$2",
        [safeServiceId, key]
      );
      if (existing.rowCount) return { ...existing.rows[0], idempotentReplay: true };
      const revisionResult = await client.query("SELECT COALESCE(MAX(revision),0)+1 AS revision FROM n_rp_deployments WHERE service_id=$1", [safeServiceId]);
      const revision = Number(revisionResult.rows[0].revision);
      const id = randomUUID();
      const result = await client.query(
        "INSERT INTO n_rp_deployments(id, service_id, revision, idempotency_key, source_revision, spec_version_snapshot) VALUES($1,$2,$3,$4,$5,$6) RETURNING id, service_id, revision, status, source_revision, spec_version_snapshot, artifact_digest, created_at, updated_at",
        [id, safeServiceId, revision, key, sourceRevision, service.rows[0].spec_version]
      );
      const buildId = randomUUID();
      await client.query(
        "INSERT INTO n_rp_builds(id, deployment_id, source_revision, spec_snapshot, spec_version_snapshot) VALUES($1,$2,$3,$4::jsonb,$5)",
        [buildId, id, sourceRevision, JSON.stringify(service.rows[0].spec), service.rows[0].spec_version]
      );
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','build.queued',$2::jsonb)",
        [buildId, JSON.stringify({ executionStarted: false, sourceCheckoutStarted: false })]
      );
      await client.query("UPDATE n_rp_services SET lifecycle_state='queued', updated_at=CURRENT_TIMESTAMP WHERE id=$1", [safeServiceId]);
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','deployment.queued',$2::jsonb)",
        [id, JSON.stringify({ executionStarted: false, provisioningStarted: false })]
      );
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'deployment',$3,'deployment.queued',$4::jsonb)",
        [owner, service.rows[0].project_id, id, JSON.stringify({ serviceId: safeServiceId, revision, executionStarted: false })]
      );
      return { ...result.rows[0], build_id: buildId, build_status: "queued", idempotentReplay: false };
    });
  }

  async function listDeployments(userId, serviceId) {
    const owner = ownerId(userId);
    const safeServiceId = requireSecretServiceId(serviceId);
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.spec_version_snapshot, d.artifact_digest, d.error_code, d.error_summary, d.created_at, d.updated_at FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND s.id=$2 ORDER BY d.revision DESC",
      [owner, safeServiceId]
    );
    return result.rows;
  }

  async function createRollbackDeployment(userId, serviceId, targetDeploymentId, idempotencyKey) {
    const owner = ownerId(userId);
    const safeServiceId = requireSecretServiceId(serviceId);
    if (typeof targetDeploymentId !== "string" || targetDeploymentId.length < 1 || targetDeploymentId.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(targetDeploymentId)) {
      throw Object.assign(new Error("A valid target deployment identifier is required."), { status: 400, code: "N_RP_INVALID_DEPLOYMENT_ID" });
    }
    if (typeof idempotencyKey !== "string") {
      throw Object.assign(new Error("A valid idempotency key (8-128 safe characters) is required."), { status: 400, code: "N_RP_INVALID_IDEMPOTENCY_KEY" });
    }
    const key = idempotencyKey.trim();
    if (key.length < 8 || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
      throw Object.assign(new Error("A valid idempotency key (8-128 safe characters) is required."), { status: 400, code: "N_RP_INVALID_IDEMPOTENCY_KEY" });
    }
    return withTransaction(async client => {
      const service = await client.query(
        "SELECT s.id, s.spec, s.spec_version, p.id AS project_id FROM n_rp_services s JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE s.id=$1 AND p.owner_user_id=$2 FOR UPDATE OF s",
        [safeServiceId, owner]
      );
      if (!service.rowCount) throw Object.assign(new Error("Service not found."), { status: 404, code: "N_RP_SERVICE_NOT_FOUND" });
      const replay = await client.query(
        "SELECT id, service_id, revision, status, source_revision, artifact_digest, created_at, updated_at FROM n_rp_deployments WHERE service_id=$1 AND idempotency_key=$2",
        [safeServiceId, key]
      );
      if (replay.rowCount) return { ...replay.rows[0], idempotentReplay: true };
      const target = await client.query(
        "SELECT d.id, d.source_revision, d.spec_version_snapshot, r.artifact_digest, b.spec_snapshot, b.spec_version_snapshot AS build_spec_version_snapshot, b.artifact_reference, b.sbom_digest, b.builder_provider_id, b.provenance FROM n_rp_deployments d JOIN n_rp_releases r ON r.deployment_id=d.id JOIN n_rp_builds b ON b.deployment_id=d.id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE d.id=$1 AND d.service_id=$2 AND p.owner_user_id=$3 AND d.status='live' AND r.status='healthy'",
        [targetDeploymentId, safeServiceId, owner]
      );
      if (!target.rowCount) throw Object.assign(new Error("Rollback target must be a healthy live deployment of this service."), { status: 409, code: "N_RP_ROLLBACK_TARGET_NOT_HEALTHY" });
      const revisionResult = await client.query("SELECT COALESCE(MAX(revision),0)+1 AS revision FROM n_rp_deployments WHERE service_id=$1", [safeServiceId]);
      const revision = Number(revisionResult.rows[0].revision);
      const deploymentId = randomUUID();
      const buildId = randomUUID();
      const releaseId = randomUUID();
      const source = target.rows[0];
      await client.query(
        "INSERT INTO n_rp_deployments(id, service_id, revision, idempotency_key, status, source_revision, artifact_digest, spec_version_snapshot) VALUES($1,$2,$3,$4,'deploying',$5,$6,$7)",
        [deploymentId, safeServiceId, revision, key, source.source_revision, source.artifact_digest, source.build_spec_version_snapshot]
      );
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','deployment.rollback_queued',$2::jsonb)",
        [deploymentId, JSON.stringify({ targetDeploymentId, executionStarted: false })]
      );
      await client.query(
        "INSERT INTO n_rp_builds(id, deployment_id, status, source_revision, spec_snapshot, spec_version_snapshot, builder_provider_id, artifact_digest, artifact_reference, sbom_digest, provenance) VALUES($1,$2,'succeeded',$3,$4::jsonb,$5,$6,$7,$8,$9,$10::jsonb)",
        [buildId, deploymentId, source.source_revision, JSON.stringify(source.spec_snapshot), source.build_spec_version_snapshot, source.builder_provider_id, source.artifact_digest, source.artifact_reference, source.sbom_digest, JSON.stringify({ ...source.provenance, rollbackOf: targetDeploymentId })]
      );
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'succeeded','build.rollback_artifact_reused',$2::jsonb)",
        [buildId, JSON.stringify({ targetDeploymentId, artifactDigest: source.artifact_digest, buildExecuted: false })]
      );
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'queued','built','deployment.rollback_artifact_ready',$2::jsonb)",
        [deploymentId, JSON.stringify({ targetDeploymentId, artifactDigest: source.artifact_digest })]
      );
      await client.query(
        "INSERT INTO n_rp_releases(id, deployment_id, service_id, artifact_digest, health_check_path, rollback_of_deployment_id) VALUES($1,$2,$3,$4,$5,$6)",
        [releaseId, deploymentId, safeServiceId, source.artifact_digest, typeof source.spec_snapshot?.healthCheckPath === "string" ? source.spec_snapshot.healthCheckPath : null, targetDeploymentId]
      );
      await client.query(
        "INSERT INTO n_rp_release_events(release_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','release.rollback_queued',$2::jsonb)",
        [releaseId, JSON.stringify({ targetDeploymentId, executionStarted: false, runtimeProvisioningStarted: false })]
      );
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'built','deploying','deployment.rollback_rollout_queued',$2::jsonb)",
        [deploymentId, JSON.stringify({ releaseId, targetDeploymentId, executionStarted: false })]
      );
      await client.query("UPDATE n_rp_services SET lifecycle_state='deploying', updated_at=CURRENT_TIMESTAMP WHERE id=$1", [safeServiceId]);
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) VALUES($1,$2,'deployment',$3,'deployment.rollback_requested',$4::jsonb)",
        [owner, service.rows[0].project_id, deploymentId, JSON.stringify({ targetDeploymentId, artifactDigest: source.artifact_digest })]
      );
      return { id: deploymentId, service_id: safeServiceId, revision, status: "deploying", source_revision: source.source_revision, spec_version_snapshot: source.build_spec_version_snapshot, artifact_digest: source.artifact_digest, build_id: buildId, release_id: releaseId, rollback_of: targetDeploymentId, idempotentReplay: false };
    });
  }

  async function getDeployment(userId, deploymentId) {
    const owner = ownerId(userId);
    const safeDeploymentId = requireNativeResourceId(deploymentId);
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, d.spec_version_snapshot, d.artifact_digest, d.error_code, d.error_summary, d.created_at, d.updated_at FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [owner, safeDeploymentId]
    );
    return result.rows[0] || null;
  }

  async function transitionDeployment(deploymentId, expectedStatus, nextStatus, metadata = {}) {
    const safeDeploymentId = requireNativeResourceId(deploymentId);
    const { canTransitionDeployment } = require("./n-rendering-power-contracts");
    if (!canTransitionDeployment(expectedStatus, nextStatus)) {
      throw Object.assign(new Error("Deployment state transition is not allowed."), { status: 409, code: "N_RP_INVALID_DEPLOYMENT_TRANSITION" });
    }
    const safeMetadata = metadata == null ? Object.create(null) : cloneSafeJsonData(metadata);
    let metadataJson;
    try { metadataJson = JSON.stringify(safeMetadata); } catch { metadataJson = ""; }
    if (!metadataJson || Buffer.byteLength(metadataJson, "utf8") > 8192) {
      throw Object.assign(new Error("Deployment event metadata is invalid or exceeds the size limit."), { status: 400, code: "N_RP_INVALID_DEPLOYMENT_EVENT_METADATA" });
    }
    return withTransaction(async client => {
      if (nextStatus === "deploying") {
        const newer = await client.query(
          "SELECT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$1) AS has_newer",
          [safeDeploymentId]
        );
        if (newer.rows[0]?.has_newer) throw Object.assign(new Error("A newer deployment exists; this revision cannot be promoted."), { status: 409, code: "N_RP_DEPLOYMENT_SUPERSEDED" });
      }
      const updated = await client.query(
        "UPDATE n_rp_deployments SET status=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, service_id, revision, status, updated_at",
        [safeDeploymentId, expectedStatus, nextStatus]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Deployment state changed or does not exist."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [safeDeploymentId, expectedStatus, nextStatus, `deployment.${nextStatus}`, metadataJson]
      );
      if (nextStatus === "deploying") {
        const build = await client.query(
          "SELECT d.artifact_digest, s.spec FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id WHERE d.id=$1 FOR UPDATE OF d",
          [safeDeploymentId]
        );
        const digest = build.rows[0]?.artifact_digest;
        if (!/^sha256:[a-f0-9]{64}$/.test(String(digest || ""))) {
          throw Object.assign(new Error("A digest-verified build artifact is required before creating a runtime release."), { status: 409, code: "N_RP_BUILD_ARTIFACT_REQUIRED" });
        }
        const releaseId = randomUUID();
        const healthCheckPath = typeof build.rows[0].spec?.healthCheckPath === "string" ? build.rows[0].spec.healthCheckPath : null;
        await client.query(
          "INSERT INTO n_rp_releases(id, deployment_id, service_id, artifact_digest, health_check_path) VALUES($1,$2,$3,$4,$5)",
          [releaseId, safeDeploymentId, updated.rows[0].service_id, digest, healthCheckPath]
        );
        await client.query(
          "INSERT INTO n_rp_release_events(release_id, from_status, to_status, event_type, metadata) VALUES($1,NULL,'queued','release.queued',$2::jsonb)",
          [releaseId, JSON.stringify({ executionStarted: false, runtimeProvisioningStarted: false })]
        );
      }
      const serviceState = ({ queued: "queued", building: "building", built: "built", deploying: "deploying", live: "live", failed: "failed", cancelled: "stopped" })[nextStatus];
      if (serviceState) {
        await client.query("UPDATE n_rp_services SET lifecycle_state=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$3)", [updated.rows[0].service_id, serviceState, safeDeploymentId]);
      }
      await client.query(
        "INSERT INTO n_rp_audit_events(owner_user_id, project_id, resource_type, resource_id, action, metadata) SELECT p.owner_user_id, p.id, 'deployment', $1, $2, $3::jsonb FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE d.id=$1",
        [safeDeploymentId, `deployment.${nextStatus}`, JSON.stringify({ from: expectedStatus, to: nextStatus })]
      );
      return updated.rows[0];
    });
  }

  async function listDeploymentEvents(userId, deploymentId) {
    const owner = ownerId(userId);
    const safeDeploymentId = requireNativeResourceId(deploymentId);
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_deployment_events ev JOIN n_rp_deployments d ON d.id=ev.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [owner, safeDeploymentId]
    );
    return result.rows;
  }



  async function getRelease(userId, deploymentId) {
    const owner = ownerId(userId);
    const safeDeploymentId = requireNativeResourceId(deploymentId);
    const result = await pool.query(
      "SELECT r.id, r.deployment_id, r.service_id, r.artifact_digest, r.status, r.runtime_provider_id, r.endpoint, r.health_check_path, r.health_check_result, r.rollback_of_deployment_id, r.error_code, r.error_summary, r.created_at, r.updated_at, r.ready_at, r.stopped_at FROM n_rp_releases r JOIN n_rp_deployments d ON d.id=r.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [owner, safeDeploymentId]
    );
    return result.rows[0] || null;
  }

  async function listReleaseEvents(userId, deploymentId) {
    const owner = ownerId(userId);
    const safeDeploymentId = requireNativeResourceId(deploymentId);
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_release_events ev JOIN n_rp_releases r ON r.id=ev.release_id JOIN n_rp_deployments d ON d.id=r.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [owner, safeDeploymentId]
    );
    return result.rows;
  }


  async function transitionRelease(releaseId, expectedStatus, nextStatus, metadata = {}) {
    const safeReleaseId = requireNativeResourceId(releaseId, "N_RP_INVALID_RELEASE_ID", "release");
    const allowed = {
      queued: ["starting", "failed", "stopped"],
      starting: ["healthy", "unhealthy", "failed", "stopped"],
      unhealthy: ["starting", "failed", "stopped"],
      healthy: ["unhealthy", "stopped"]
    };
    if (!allowed[expectedStatus]?.includes(nextStatus)) {
      throw Object.assign(new Error("Runtime release state transition is not allowed."), { status: 409, code: "N_RP_INVALID_RELEASE_TRANSITION" });
    }
    if (metadata != null && !isPlainDataRecord(metadata, ["runtimeProviderId", "endpoint", "healthAttestation", "reason"])) {
      throw Object.assign(new Error("Release metadata must be a plain data record with supported fields only."), { status: 400, code: "N_RP_INVALID_RELEASE_METADATA" });
    }
    const input = Object.create(null);
    if (metadata != null) {
      for (const key of Object.getOwnPropertyNames(metadata)) {
        const descriptor = Object.getOwnPropertyDescriptor(metadata, key);
        if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
          throw Object.assign(new Error("Release metadata accessors are not supported."), { status: 400, code: "N_RP_INVALID_RELEASE_METADATA" });
        }
        input[key] = descriptor.value;
      }
    }
    const trustedAttestation = isNativeRuntimeHealthAttestation(input.healthAttestation) ? input.healthAttestation : null;
    const attestedProviderId = trustedAttestation ? trustedAttestation.providerId : null;
    const attestedEndpoint = trustedAttestation ? trustedAttestation.endpoint : null;
    const providerId = input.runtimeProviderId == null ? (typeof attestedProviderId === "string" ? attestedProviderId : null) : input.runtimeProviderId;
    const endpoint = input.endpoint == null ? (typeof attestedEndpoint === "string" ? attestedEndpoint : null) : input.endpoint;
    if ((providerId !== null && (typeof providerId !== "string" || providerId.length > 63 || /[\\u0000-\\u0020\\u007f]/.test(providerId))) ||
        (endpoint !== null && (typeof endpoint !== "string" || endpoint.length > 2048 || /[\\u0000-\\u0020\\u007f]/.test(endpoint)))) {
      throw Object.assign(new Error("Runtime provider and endpoint metadata must be bounded printable primitive strings."), { status: 400, code: "N_RP_INVALID_RELEASE_METADATA" });
    }
    if (nextStatus === "starting" && (!providerId || !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(providerId))) {
      throw Object.assign(new Error("Starting a release requires a valid registered runtime provider identifier."), { status: 400, code: "N_RP_INVALID_RUNTIME_PROVIDER" });
    }
    if (endpoint !== null) {
      let parsed;
      try { parsed = new URL(endpoint); } catch { parsed = null; }
      if (endpoint.length > 2048 || /[\\u0000-\\u0020\\u007f-\\u009f]/.test(endpoint) ||
          !parsed || !["http:", "https:"].includes(parsed.protocol) || !parsed.hostname ||
          parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw Object.assign(new Error("Runtime endpoint must be a credential-free HTTP(S) URL without query or fragment."), { status: 400, code: "N_RP_INVALID_RUNTIME_ENDPOINT" });
      }
    }
    let health = null;
    if (nextStatus === "healthy" || nextStatus === "unhealthy") {
      const attestation = input.healthAttestation;
      if (isConsumedNativeRuntimeHealthAttestation(attestation)) {
        throw Object.assign(new Error("Runtime health attestation has already been consumed."), { status: 409, code: "N_RP_HEALTH_ATTESTATION_REPLAYED" });
      }
      if (!isNativeRuntimeHealthAttestation(attestation) || !attestation.result || typeof attestation.result.healthy !== "boolean") {
        throw Object.assign(new Error("Release health transitions require a health attestation created by a registered native runtime provider."), { status: 400, code: "N_RP_INVALID_HEALTH_ATTESTATION" });
      }
      health = attestation.result;
      if ((nextStatus === "healthy") !== health.healthy) {
        throw Object.assign(new Error("Health result does not match requested release state."), { status: 400, code: "N_RP_HEALTH_STATE_MISMATCH" });
      }
    }
    if (input.reason !== undefined && (typeof input.reason !== "string" || input.reason.length > 200 ||
        /[\\u0000-\\u001f\\u007f-\\u009f]/.test(input.reason) ||
        /(?:bearer\\s+|token\\s*[:=]|password\\s*[:=]|secret\\s*[:=]|credential\\s*[:=]|api[_-]?key\\s*[:=]|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(input.reason))) {
      throw Object.assign(new Error("Release reason must be short and must not contain secret-like content."), { status: 400, code: "N_RP_INVALID_RELEASE_REASON" });
    }
    return withTransaction(async client => {
      if (nextStatus === "healthy" || nextStatus === "unhealthy") {
        const attestation = input.healthAttestation;
        const current = await client.query(
          "SELECT id, runtime_provider_id, endpoint, artifact_digest FROM n_rp_releases WHERE id=$1 FOR UPDATE",
          [safeReleaseId]
        );
        if (!current.rowCount) throw Object.assign(new Error("Release state changed or does not exist."), { status: 409, code: "N_RP_RELEASE_STATE_CONFLICT" });
        const issuedAt = Date.parse(attestation.issuedAt);
        if (attestation.releaseId !== safeReleaseId || attestation.providerId !== current.rows[0].runtime_provider_id ||
            attestation.endpoint !== current.rows[0].endpoint || attestation.artifactDigest !== current.rows[0].artifact_digest ||
            !Number.isFinite(issuedAt) || Date.now() - issuedAt > 60000 || issuedAt > Date.now() + 5000) {
          throw Object.assign(new Error("Runtime health attestation is stale or does not match this exact release, provider, endpoint and artifact."), { status: 409, code: "N_RP_RUNTIME_HEALTH_ATTESTATION_MISMATCH" });
        }
        if (!consumeNativeRuntimeHealthAttestation(attestation)) {
          throw Object.assign(new Error("Runtime health attestation has already been consumed."), { status: 409, code: "N_RP_HEALTH_ATTESTATION_REPLAYED" });
        }
      }
      const updated = await client.query(
        "UPDATE n_rp_releases SET status=$3, runtime_provider_id=COALESCE($4,runtime_provider_id), endpoint=COALESCE($5,endpoint), health_check_result=COALESCE($6::jsonb,health_check_result), ready_at=CASE WHEN $3='healthy' THEN CURRENT_TIMESTAMP ELSE ready_at END, stopped_at=CASE WHEN $3='stopped' THEN CURRENT_TIMESTAMP ELSE stopped_at END, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, deployment_id, service_id, status, runtime_provider_id, endpoint, health_check_result, rollback_of_deployment_id",
        [safeReleaseId, expectedStatus, nextStatus, providerId, endpoint, health ? JSON.stringify(health) : null]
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
        [safeReleaseId, expectedStatus, nextStatus, `release.${nextStatus}`, JSON.stringify(eventMetadata)]
      );
      if (nextStatus === "healthy" && updated.rows[0].rollback_of_deployment_id) {
        const targetDeploymentId = updated.rows[0].rollback_of_deployment_id;
        const prior = await client.query(
          "UPDATE n_rp_releases SET status='rolled_back', stopped_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE deployment_id=$1 AND status='healthy' RETURNING id",
          [targetDeploymentId]
        );
        if (!prior.rowCount) throw Object.assign(new Error("Rollback target is no longer the active healthy release."), { status: 409, code: "N_RP_ROLLBACK_TARGET_CHANGED" });
        await client.query(
          "INSERT INTO n_rp_release_events(release_id, from_status, to_status, event_type, metadata) VALUES($1,'healthy','rolled_back','release.rolled_back',$2::jsonb)",
          [prior.rows[0].id, JSON.stringify({ replacedByDeploymentId: updated.rows[0].deployment_id })]
        );
        const rolledBack = await client.query(
          "UPDATE n_rp_deployments SET status='rolled_back', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='live' RETURNING id, service_id",
          [targetDeploymentId]
        );
        if (!rolledBack.rowCount) throw Object.assign(new Error("Rollback target deployment is no longer live."), { status: 409, code: "N_RP_ROLLBACK_TARGET_CHANGED" });
        await client.query(
          "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'live','rolled_back','deployment.rolled_back',$2::jsonb)",
          [targetDeploymentId, JSON.stringify({ replacedByDeploymentId: updated.rows[0].deployment_id })]
        );
      }
      if (nextStatus === "healthy" || nextStatus === "failed") {
        const deploymentStatus = nextStatus === "healthy" ? "live" : "failed";
        const deployment = await client.query(
          "UPDATE n_rp_deployments SET status=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='deploying' RETURNING id, service_id",
          [updated.rows[0].deployment_id, deploymentStatus]
        );
        if (!deployment.rowCount) throw Object.assign(new Error("Deployment is not awaiting runtime health promotion."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
        await client.query(
          "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'deploying',$2,$3,$4::jsonb)",
          [updated.rows[0].deployment_id, deploymentStatus, `deployment.${deploymentStatus}`, JSON.stringify({ releaseId: safeReleaseId })]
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
    const owner = ownerId(userId);
    const safeDeploymentId = requireNativeResourceId(deploymentId);
    const result = await pool.query(
      "SELECT b.id, b.deployment_id, b.status, b.source_revision, b.spec_snapshot, b.spec_version_snapshot, b.builder_provider_id, b.artifact_digest, b.artifact_reference, b.sbom_digest, b.provenance, b.error_code, b.error_summary, b.created_at, b.updated_at FROM n_rp_builds b JOIN n_rp_deployments d ON d.id=b.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2",
      [owner, safeDeploymentId]
    );
    return result.rows[0] || null;
  }

  async function listQueuedBuilds(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20));
    const result = await pool.query(
      "SELECT b.id, b.deployment_id, b.status, b.source_revision, b.spec_snapshot, b.spec_version_snapshot, d.spec_version_snapshot AS deployment_spec_version_snapshot, d.service_id FROM n_rp_builds b JOIN n_rp_deployments d ON d.id=b.deployment_id WHERE b.status='queued' ORDER BY b.created_at, b.id LIMIT $1",
      [safeLimit]
    );
    return result.rows;
  }

  async function listBuildEvents(userId, deploymentId) {
    const owner = ownerId(userId);
    const safeDeploymentId = requireNativeResourceId(deploymentId);
    const result = await pool.query(
      "SELECT ev.id, ev.from_status, ev.to_status, ev.event_type, ev.metadata, ev.created_at FROM n_rp_build_events ev JOIN n_rp_builds b ON b.id=ev.build_id JOIN n_rp_deployments d ON d.id=b.deployment_id JOIN n_rp_services s ON s.id=d.service_id JOIN n_rp_environments e ON e.id=s.environment_id JOIN n_rp_projects p ON p.id=e.project_id WHERE p.owner_user_id=$1 AND d.id=$2 ORDER BY ev.created_at, ev.id",
      [owner, safeDeploymentId]
    );
    return result.rows;
  }

  function requireBuildLeaseShape(lease) {
    if (!isPlainDataRecord(lease, ["workerId", "leaseToken"], ["workerId", "leaseToken"]) ||
        typeof lease.workerId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(lease.workerId) ||
        typeof lease.leaseToken !== "string" || lease.leaseToken.length < 32 || lease.leaseToken.length > 4096) {
      throw Object.assign(new Error("A valid plain build worker lease record is required."), { status: 401, code: "N_RP_BUILD_LEASE_INVALID" });
    }
    return { workerId: lease.workerId, leaseToken: lease.leaseToken };
  }

  function normalizeBuildEventMetadata(metadata) {
    const allowedKeys = ["errorCode", "source", "reason", "worker", "workerId", "attempt", "maxAttempts", "leaseRevoked"];
    if (metadata == null) return {};
    if (!isPlainDataRecord(metadata, allowedKeys)) {
      throw Object.assign(new Error("Build event metadata must be a plain data record with supported fields only."), { status: 400, code: "N_RP_INVALID_BUILD_EVENT_METADATA" });
    }
    const entries = Object.getOwnPropertyNames(metadata).map(key => {
      const descriptor = Object.getOwnPropertyDescriptor(metadata, key);
      if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
        throw Object.assign(new Error("Build event metadata accessors are not supported."), { status: 400, code: "N_RP_INVALID_BUILD_EVENT_METADATA" });
      }
      return [key, descriptor.value];
    });
    if (entries.length > 8) throw Object.assign(new Error("Build event metadata has too many fields."), { status: 400, code: "N_RP_INVALID_BUILD_EVENT_METADATA" });
    const safe = {};
    for (const [key, value] of entries) {
      if (!allowedKeys.includes(key) || /secret|token|password|credential|api.?key|private.?key/i.test(key)) {
        throw Object.assign(new Error("Build event metadata contains an unsupported or sensitive field."), { status: 400, code: "N_RP_INVALID_BUILD_EVENT_METADATA" });
      }
      if (typeof value === "string") {
        if (value.length > 160 || /(?:bearer\s+|password\s*[:=]|token\s*[:=]|api[_-]?key\s*[:=]|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(value)) {
          throw Object.assign(new Error("Build event metadata contains an unsafe value."), { status: 400, code: "N_RP_INVALID_BUILD_EVENT_METADATA" });
        }
        safe[key] = value;
      } else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
        safe[key] = value;
      } else {
        throw Object.assign(new Error("Build event metadata values must be bounded scalar values."), { status: 400, code: "N_RP_INVALID_BUILD_EVENT_METADATA" });
      }
    }
    if (Buffer.byteLength(JSON.stringify(safe), "utf8") > 1024) {
      throw Object.assign(new Error("Build event metadata exceeds the size limit."), { status: 400, code: "N_RP_INVALID_BUILD_EVENT_METADATA" });
    }
    return safe;
  }

  async function transitionBuild(buildId, expectedStatus, nextStatus, metadata = {}, lease = {}) {
    const safeBuildId = requireNativeResourceId(buildId, "N_RP_INVALID_BUILD_ID", "build");
    const safeMetadata = normalizeBuildEventMetadata(metadata);
    const allowed = { queued: ["cancelled"], building: ["failed", "cancelled"], succeeded: [], failed: [], cancelled: [] };
    if (!allowed[expectedStatus]?.includes(nextStatus)) {
      throw Object.assign(new Error("Build state transition is not allowed."), { status: 409, code: "N_RP_INVALID_BUILD_TRANSITION" });
    }
    const safeLease = expectedStatus === "building" ? requireBuildLeaseShape(lease) : null;
    return withTransaction(async client => {
      if (safeLease) {
        await buildLeases.assertLease(client, safeBuildId, safeLease.workerId, safeLease.leaseToken);
      }
      const updated = await client.query(
        "UPDATE n_rp_builds SET status=$3, lease_token_hash=NULL, lease_owner=NULL, lease_expires_at=NULL, lease_heartbeat_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status=$2 RETURNING id, deployment_id, status, source_revision, updated_at",
        [safeBuildId, expectedStatus, nextStatus]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Build state changed or does not exist."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,$2,$3,$4,$5::jsonb)",
        [safeBuildId, expectedStatus, nextStatus, `build.${nextStatus}`, JSON.stringify(safeMetadata)]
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

  async function recordBuildArtifact(buildId, artifact, lease = {}) {
    const safeBuildId = requireNativeResourceId(buildId, "N_RP_INVALID_BUILD_ID", "build");
    if (!isPlainDataRecord(artifact,
      ["digest", "reference", "sbomDigest", "builderProviderId", "provenance"],
      ["digest", "reference", "builderProviderId", "provenance"])) {
      throw Object.assign(new Error("Build artifact and provenance must be plain data records with the exact supported fields."), { status: 400, code: "N_RP_INVALID_BUILD_ARTIFACT" });
    }
    const artifactSnapshot = Object.create(null);
    for (const key of Object.getOwnPropertyNames(artifact)) {
      const descriptor = Object.getOwnPropertyDescriptor(artifact, key);
      if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
        throw Object.assign(new Error("Build artifact accessors are not supported."), { status: 400, code: "N_RP_INVALID_BUILD_ARTIFACT" });
      }
      artifactSnapshot[key] = descriptor.value;
    }
    const rawProvenance = artifactSnapshot.provenance;
    if (!isPlainDataRecord(rawProvenance,
      ["builderId", "sourceRevision", "keyId", "issuedAt", "signature"],
      ["builderId", "sourceRevision", "keyId", "issuedAt", "signature"])) {
      throw Object.assign(new Error("Build provenance must be a plain data record with the exact supported fields."), { status: 400, code: "N_RP_INVALID_BUILD_ARTIFACT" });
    }
    const provenance = Object.create(null);
    for (const key of Object.getOwnPropertyNames(rawProvenance)) {
      const descriptor = Object.getOwnPropertyDescriptor(rawProvenance, key);
      if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
        throw Object.assign(new Error("Build provenance accessors are not supported."), { status: 400, code: "N_RP_INVALID_BUILD_ARTIFACT" });
      }
      provenance[key] = descriptor.value;
    }
    const digest = artifactSnapshot.digest;
    const reference = artifactSnapshot.reference;
    const sbomDigest = artifactSnapshot.sbomDigest == null ? null : artifactSnapshot.sbomDigest;
    const builderId = artifactSnapshot.builderProviderId;
    if (typeof digest !== "string" || typeof reference !== "string" ||
        typeof builderId !== "string" ||
        (artifactSnapshot.sbomDigest !== undefined && artifactSnapshot.sbomDigest !== null && typeof artifactSnapshot.sbomDigest !== "string") ||
        (provenance.sourceRevision !== null && typeof provenance.sourceRevision !== "string")) {
      throw Object.assign(new Error("Build artifact fields must use their canonical string and nullable-string types."), { status: 400, code: "N_RP_INVALID_BUILD_ARTIFACT" });
    }
    let provenanceJson = "";
    try { provenanceJson = JSON.stringify(provenance); } catch { provenanceJson = ""; }
    if (!/^sha256:[a-f0-9]{64}$/.test(digest) ||
        !/^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(reference) || !reference.endsWith("@" + digest) ||
        (sbomDigest !== null && !/^sha256:[a-f0-9]{64}$/.test(sbomDigest)) ||
        !/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(builderId) ||
        !provenance || typeof provenance !== "object" || Array.isArray(provenance) || provenance.builderId !== builderId ||
         typeof provenance.keyId !== "string" || !/^[a-zA-Z0-9._-]{3,80}$/.test(provenance.keyId) ||
         typeof provenance.issuedAt !== "string" || Number.isNaN(Date.parse(provenance.issuedAt)) ||
         typeof provenance.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(provenance.signature) ||
         !provenanceJson || provenanceJson.length > 32768 || /secret|token|password|credential|api.?key|private.?key/i.test(provenanceJson)) {
      throw Object.assign(new Error("Build artifact must include verified SHA-256 digest, immutable OCI reference, builder identity and provenance."), { status: 400, code: "N_RP_INVALID_BUILD_ARTIFACT" });
    }
    const safeLease = requireBuildLeaseShape(lease);
    return withTransaction(async client => {
      await buildLeases.assertLease(client, safeBuildId, safeLease.workerId, safeLease.leaseToken);
      const current = await client.query("SELECT source_revision FROM n_rp_builds WHERE id=$1 AND status='building' FOR UPDATE", [safeBuildId]);
      if (!current.rowCount) throw Object.assign(new Error("Build must be in building state before an artifact can be recorded."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      if (provenance.sourceRevision !== current.rows[0].source_revision) {
        throw Object.assign(new Error("Build provenance source revision does not match the queued source revision."), { status: 400, code: "N_RP_BUILD_PROVENANCE_MISMATCH" });
      }
      if (typeof verifyBuildProvenance !== "function" || verifyBuildProvenance.configured !== true) {
        throw Object.assign(new Error("Signed build provenance verification is not configured; artifact acceptance remains disabled."), { status: 503, code: "N_RP_BUILD_PROVENANCE_VERIFIER_NOT_CONFIGURED" });
      }
      const provenanceVerified = verifyBuildProvenance({
        buildId: safeBuildId,
        sourceRevision: current.rows[0].source_revision,
        artifact: { digest, reference, sbomDigest, builderProviderId: builderId },
        provenance
      }) === true;
      if (!provenanceVerified) {
        throw Object.assign(new Error("Build provenance signature is invalid or does not bind this build and artifact."), { status: 422, code: "N_RP_BUILD_PROVENANCE_INVALID" });
      }
      const updated = await client.query(
        "UPDATE n_rp_builds SET status='succeeded', lease_token_hash=NULL, lease_owner=NULL, lease_expires_at=NULL, lease_heartbeat_at=NULL, builder_provider_id=$2, artifact_digest=$3, artifact_reference=$4, sbom_digest=$5, provenance=$6::jsonb, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='building' RETURNING id, deployment_id, status, artifact_digest, artifact_reference, sbom_digest",
        [safeBuildId, builderId, digest, reference, sbomDigest, provenanceJson]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Build must be in building state before an artifact can be recorded."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,'building','succeeded','build.artifact_recorded',$2::jsonb)",
        [safeBuildId, JSON.stringify({ builderProviderId: builderId, artifactDigest: digest, sbomDigest })]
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

  async function cancelBuildRequest(ownerUserId, deploymentId, reason = "user_requested") {
    const owner = ownerId(ownerUserId);
    const safeDeploymentId = requireNativeResourceId(deploymentId);
    if (reason !== undefined && reason !== null && typeof reason !== "string") {
      throw Object.assign(new Error("Build cancellation reason must be a primitive string."), { status: 400, code: "N_RP_INVALID_BUILD_EVENT_METADATA" });
    }
    const safeReason = reason == null || reason === "" ? "user_requested" : reason;
    if (safeReason.length > 120 || /[\u0000-\u001f\u007f-\u009f]/.test(safeReason) ||
        /(?:bearer\s+|password\s*[:=]|token\s*[:=]|secret\s*[:=]|credential\s*[:=]|api[_-]?key\s*[:=]|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(safeReason)) {
      throw Object.assign(new Error("Build cancellation reason must be bounded, printable and free of secret-like content."), { status: 400, code: "N_RP_INVALID_BUILD_EVENT_METADATA" });
    }
    return withTransaction(async client => {
      const current = await client.query(
        `SELECT b.id, b.status, d.id AS deployment_id, d.service_id
           FROM n_rp_builds b
           JOIN n_rp_deployments d ON d.id=b.deployment_id
           JOIN n_rp_services s ON s.id=d.service_id
           JOIN n_rp_environments e ON e.id=s.environment_id
           JOIN n_rp_projects p ON p.id=e.project_id
          WHERE p.owner_user_id=$1 AND d.id=$2
          FOR UPDATE OF b, d`,
        [owner, safeDeploymentId]
      );
      if (!current.rowCount) return null;
      const build = current.rows[0];
      if (!["queued", "building"].includes(build.status)) {
        throw Object.assign(new Error("Only queued or building build requests can be cancelled here."), { status: 409, code: "N_RP_BUILD_NOT_CANCELLABLE" });
      }
      const updated = await client.query(
        `UPDATE n_rp_builds
            SET status='cancelled', lease_token_hash=NULL, lease_owner=NULL,
                lease_expires_at=NULL, lease_heartbeat_at=NULL, updated_at=CURRENT_TIMESTAMP
          WHERE id=$1 AND status=$2
          RETURNING id, deployment_id, status, source_revision, updated_at`,
        [build.id, build.status]
      );
      if (!updated.rowCount) throw Object.assign(new Error("Build state changed during cancellation."), { status: 409, code: "N_RP_BUILD_STATE_CONFLICT" });
      const deployment = await client.query(
        `UPDATE n_rp_deployments SET status='cancelled', updated_at=CURRENT_TIMESTAMP
          WHERE id=$1 AND status IN ('queued','building') RETURNING id, service_id`,
        [safeDeploymentId]
      );
      if (!deployment.rowCount) throw Object.assign(new Error("Deployment state changed during cancellation."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,$2,'cancelled','build.owner_cancelled',$3::jsonb)",
        [build.id, build.status, JSON.stringify({ reason: safeReason, leaseRevoked: true })]
      );
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,$2,'cancelled','deployment.owner_cancelled',$3::jsonb)",
        [safeDeploymentId, build.status, JSON.stringify({ reason: safeReason, buildId: build.id })]
      );
      await client.query(
        "UPDATE n_rp_services SET lifecycle_state='stopped', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$2)",
        [build.service_id, safeDeploymentId]
      );
      return updated.rows[0];
    });
  }

  async function countQueuedBuilds() {
    const result = await pool.query("SELECT COUNT(*)::int AS count FROM n_rp_builds WHERE status='queued'");
    return Number(result.rows[0]?.count || 0);
  }

  async function countQueuedReleases() {
    const result = await pool.query("SELECT COUNT(*)::int AS count FROM n_rp_releases WHERE status='queued'");
    return Number(result.rows[0]?.count || 0);
  }

  async function listQueuedDeployments(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20));
    const result = await pool.query(
      "SELECT d.id, d.service_id, d.revision, d.status, d.source_revision, s.spec, s.service_type, s.runtime, s.name AS service_name FROM n_rp_deployments d JOIN n_rp_services s ON s.id=d.service_id WHERE d.status='queued' ORDER BY d.created_at, d.id LIMIT $1",
      [safeLimit]
    );
    return result.rows;
  }

  return { ensureSchema, getOwnerResourceQuota, buildClaimsEnabled: buildLeases.claimEnabled === true, buildProvenanceVerifierConfigured: verifyBuildProvenance?.configured === true, claimNextBuild: buildLeases.claimNextBuild, heartbeatBuildLease: buildLeases.heartbeat, assertBuildLease: buildLeases.assertLease, releaseBuildLease: buildLeases.release, failExhaustedBuilds: buildLeases.failExhaustedBuilds, createProject, listProjects, listAuditEvents, createEnvironment, listEnvironments, createService, getService, updateServiceSpec, listServiceSpecRevisions, listServices, putServiceSecret, listServiceSecretNames, deleteServiceSecret, getServiceSecretsForExecution, createDeployment, createRollbackDeployment, listDeployments, getDeployment, transitionDeployment, listDeploymentEvents, listQueuedDeployments, countQueuedReleases, getBuild, listQueuedBuilds, countQueuedBuilds, listBuildEvents, getRelease, listReleaseEvents, transitionRelease, transitionBuild, recordBuildArtifact, cancelBuildRequest };
}

module.exports = { createNativeNRenderingPowerStore };
