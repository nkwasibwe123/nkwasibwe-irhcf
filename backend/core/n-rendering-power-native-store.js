"use strict";

const { randomUUID } = require("node:crypto");

function createNativeNRenderingPowerStore(pool) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new Error("Native N-RP store requires a PostgreSQL pool.");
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
        name TEXT NOT NULL CHECK (name ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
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

  return { ensureSchema, createProject, listProjects, createEnvironment, listEnvironments, createService, listServices };
}

module.exports = { createNativeNRenderingPowerStore };
