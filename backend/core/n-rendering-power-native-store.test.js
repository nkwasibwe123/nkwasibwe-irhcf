"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeNRenderingPowerStore } = require("./n-rendering-power-native-store");

function fakePool({ projectExists = true, environmentExists = true } = {}) {
  const statements = [];
  const deployments = [];
  const pool = {
    statements,
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes("SELECT s.id, s.environment_id, p.id AS project_id")) return { rowCount: 1, rows: [{ id: params[0], project_id: "project-1" }] };
      if (sql.includes("FROM n_rp_deployments WHERE service_id=$1 AND idempotency_key=$2")) {
        const found = deployments.find(d => d.service_id === params[0] && d.idempotency_key === params[1]);
        return { rowCount: found ? 1 : 0, rows: found ? [{ ...found, idempotentReplay: true }] : [] };
      }
      if (sql.includes("SELECT COALESCE(MAX(revision)")) return { rows: [{ revision: String(deployments.filter(d => d.service_id === params[0]).length + 1) }] };
      if (sql.includes("INSERT INTO n_rp_deployments")) {
        const row = { id: params[0], service_id: params[1], revision: params[2], idempotency_key: params[3], source_revision: params[4], status: "queued", created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        deployments.push(row); return { rowCount: 1, rows: [row] };
      }
      if (sql.includes("UPDATE n_rp_deployments SET status=")) {
        const row = deployments.find(d => d.id === params[0] && d.status === params[1]);
        if (!row) return { rowCount: 0, rows: [] };
        row.status = params[2]; return { rowCount: 1, rows: [{ id: row.id, service_id: row.service_id, revision: row.revision, status: row.status }] };
      }
      if (sql.includes("FROM n_rp_deployments d JOIN n_rp_services s") && sql.includes("ORDER BY d.revision DESC")) return { rows: deployments.filter(d => d.service_id === params[1]).map(d => ({ id: d.id, service_id: d.service_id, revision: d.revision, status: d.status })) };
      if (sql.includes("FROM n_rp_deployment_events ev")) return { rows: [] };
      if (sql.includes("FROM n_rp_deployments d JOIN n_rp_services s") && sql.includes("d.id=$2")) return { rows: deployments.filter(d => d.id === params[1]) };
      if (sql.includes("FROM n_rp_projects WHERE id=")) return { rowCount: projectExists ? 1 : 0, rows: projectExists ? [{ id: params[0] }] : [] };
      if (sql.includes("FROM n_rp_environments e JOIN n_rp_projects")) return { rowCount: environmentExists ? 1 : 0, rows: environmentExists ? [{ id: params[0], project_id: "project-1" }] : [] };
      if (sql.includes("SELECT id, slug, name, created_at, updated_at")) return { rows: [{ id: "project-1", slug: "irhcf", name: "IRHCF" }] };
      if (sql.includes("SELECT e.id, e.project_id, e.name")) return { rows: [{ id: "env-1", project_id: params[1], name: "production" }] };
      if (sql.includes("SELECT s.id, s.environment_id")) return { rows: [{ id: "service-1", environment_id: params[1], lifecycle_state: "spec_saved" }] };
      if (sql.includes("INSERT INTO n_rp_projects")) return { rows: [{ id: params[0], slug: params[2], name: params[3] }] };
      if (sql.includes("INSERT INTO n_rp_environments")) return { rows: [{ id: params[0], project_id: params[1], name: params[2] }] };
      if (sql.includes("INSERT INTO n_rp_services")) return { rows: [{ id: params[0], environment_id: params[1], name: params[2], service_type: params[3], runtime: params[4], lifecycle_state: "spec_saved" }] };
      return { rows: [], rowCount: 1 };
    },
    async connect() {
      return {
        query: async (sql, params = []) => {
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") { statements.push({ sql, params }); return { rows: [] }; }
          return pool.query(sql, params);
        },
        release() { statements.push({ sql: "RELEASE" }); }
      };
    }
  };
  return pool;
}

test("native store creates additive owner-scoped schema and indexes", async () => {
  const pool = fakePool();
  const store = createNativeNRenderingPowerStore(pool);
  await store.ensureSchema();
  const sql = pool.statements.map(x => x.sql).join("\n");
  for (const table of ["n_rp_projects", "n_rp_environments", "n_rp_services", "n_rp_deployments", "n_rp_deployment_events", "n_rp_audit_events"]) assert.ok(sql.includes(table));
  assert.match(sql, /CREATE TABLE IF NOT EXISTS/);
});

test("native store persists project, environment and service specification in transactions", async () => {
  const pool = fakePool();
  const store = createNativeNRenderingPowerStore(pool);
  const project = await store.createProject("7", { slug: "irhcf", name: "IRHCF" });
  assert.equal(project.slug, "irhcf");
  const env = await store.createEnvironment("7", project.id, { name: "production" });
  assert.equal(env.name, "production");
  const service = await store.createService("7", env.id, { name: "api", type: "web", runtime: "node" });
  assert.equal(service.lifecycle_state, "spec_saved");
  assert.equal(pool.statements.filter(x => x.sql === "BEGIN").length, 3);
  assert.equal(pool.statements.filter(x => x.sql === "COMMIT").length, 3);
  assert.ok(pool.statements.some(x => x.sql.includes("service.spec_saved")));
});

test("native store rejects invalid identities and prevents cross-owner project access", async () => {
  const pool = fakePool({ projectExists: false });
  const store = createNativeNRenderingPowerStore(pool);
  await assert.rejects(() => store.listProjects("not-an-id"), /owner identity is invalid/i);
  await assert.rejects(() => store.createProject("7", { slug: "Bad Slug", name: "bad" }), /valid slug/i);
  await assert.rejects(() => store.createEnvironment("7", "foreign-project", { name: "production" }), error => error.code === "N_RP_PROJECT_NOT_FOUND");
  assert.ok(pool.statements.some(x => x.sql === "ROLLBACK"));
});

test("native store scopes all resource listings by authenticated owner", async () => {
  const pool = fakePool();
  const store = createNativeNRenderingPowerStore(pool);
  await store.listProjects("9");
  await store.listEnvironments("9", "project-1");
  await store.listServices("9", "env-1");
  const selects = pool.statements.filter(x => x.sql.startsWith("SELECT"));
  assert.equal(selects.length, 3);
  assert.ok(selects.every(x => x.params[0] === 9));
});


test("native deployment requests are durable, sequential and idempotent", async () => {
  const pool = fakePool();
  const store = createNativeNRenderingPowerStore(pool);
  const first = await store.createDeployment("7", "service-1", "request-key-0001", "main-abc123");
  const replay = await store.createDeployment("7", "service-1", "request-key-0001", "main-abc123");
  const second = await store.createDeployment("7", "service-1", "request-key-0002", "main-def456");
  assert.equal(first.revision, 1);
  assert.equal(first.status, "queued");
  assert.equal(first.idempotentReplay, false);
  assert.equal(replay.id, first.id);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(second.revision, 2);
  assert.ok(pool.statements.some(x => x.sql.includes("deployment.queued")));
});

test("native deployment state transitions use compare-and-set and reject illegal transitions", async () => {
  const pool = fakePool();
  const store = createNativeNRenderingPowerStore(pool);
  const deployment = await store.createDeployment("7", "service-1", "request-key-0003");
  const building = await store.transitionDeployment(deployment.id, "queued", "building", { controller: "test" });
  assert.equal(building.status, "building");
  await assert.rejects(() => store.transitionDeployment(deployment.id, "queued", "live"), error => error.code === "N_RP_INVALID_DEPLOYMENT_TRANSITION");
  await assert.rejects(() => store.transitionDeployment(deployment.id, "queued", "building"), error => error.code === "N_RP_DEPLOYMENT_STATE_CONFLICT");
});

test("native deployment idempotency keys and source revisions are validated", async () => {
  const store = createNativeNRenderingPowerStore(fakePool());
  await assert.rejects(() => store.createDeployment("7", "service-1", "short"), error => error.code === "N_RP_INVALID_IDEMPOTENCY_KEY");
  await assert.rejects(() => store.createDeployment("7", "service-1", "valid-key-0001", "bad revision!"), error => error.code === "N_RP_INVALID_SOURCE_REVISION");
});
