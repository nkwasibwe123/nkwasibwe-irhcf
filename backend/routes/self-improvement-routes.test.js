"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createSelfImprovementRouter } = require("./self-improvement-routes");

async function withServer(app, callback) {
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const address = server.address();
    await callback("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test("proposal build endpoint returns lifecycle details only to the owning user", async () => {
  const pool = {
    async query(_sql, params) {
      return { rows: params[1] === 5 ? [{
        id: "proposal-1", build_status: "CANDIDATE_READY_FOR_REVIEW",
        build_lifecycle_id: "lifecycle-1", build_requested_at: null, build_error: null
      }] : [] };
    }
  };
  const lifecycle = { id: "lifecycle-1", ownerUserId: 5, status: "blocked", stage: "deploy", artifacts: [{ kind: "unpublished_candidate" }] };
  const selfImprovementBuildWorker = {
    lifecycleRuntime: { store: { async get(id) { return id === lifecycle.id ? lifecycle : null; } } }
  };
  const app = express();
  app.use("/api/self-improvement", createSelfImprovementRouter({
    pool,
    authenticateToken: (req, _res, next) => { req.user = { id: 5 }; next(); },
    taskEngine: { getRuntimeState: () => ({ running: true }) },
    selfImprovementBuildWorker
  }));
  await withServer(app, async base => {
    const response = await fetch(base + "/api/self-improvement/proposals/proposal-1/build");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.build.build_status, "CANDIDATE_READY_FOR_REVIEW");
    assert.equal(body.lifecycle.id, "lifecycle-1");
    assert.equal(body.lifecycle.ownerUserId, 5);
  });
});

test("proposal build endpoint does not disclose another user's lifecycle", async () => {
  const pool = { async query() { return { rows: [] }; } };
  const app = express();
  app.use("/api/self-improvement", createSelfImprovementRouter({
    pool,
    authenticateToken: (req, _res, next) => { req.user = { id: 6 }; next(); },
    taskEngine: { getRuntimeState: () => ({ running: true }) },
    selfImprovementBuildWorker: { lifecycleRuntime: { store: { async get() { throw new Error("must not be called"); } } } }
  }));
  await withServer(app, async base => {
    const response = await fetch(base + "/api/self-improvement/proposals/proposal-1/build");
    assert.equal(response.status, 404);
  });
});

 
test("proposal build approval is owner-scoped and limited to an unpublished candidate", async () => {
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT id,user_id,target,build_status")) {
        return { rows: [{ id: "proposal-1", user_id: 5, target: "task reliability", build_status: "NOT_REQUESTED" }] };
      }
      if (sql.startsWith("UPDATE self_improvement_proposals")) {
        const approval = JSON.parse(params[2]);
        return { rows: [{ id: params[0], target: "task reliability", build_status: "NOT_REQUESTED", build_approval: approval }] };
      }
      return { rows: [] };
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/self-improvement", createSelfImprovementRouter({
    pool,
    authenticateToken: (req, _res, next) => { req.user = { id: 5 }; next(); },
    taskEngine: { getRuntimeState: () => ({ running: true }) },
    selfImprovementBuildWorker: { lifecycleRuntime: { async start() {} } }
  }));
  await withServer(app, async base => {
    const response = await fetch(base + "/api/self-improvement/proposals/proposal-1/approve-build", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmCandidateBuild: true })
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.success, true);
    assert.equal(body.buildStarted, false);
    assert.equal(body.productionChanged, false);
    assert.equal(body.proposal.build_approval.status, "approved");
    assert.equal(body.proposal.build_approval.ownerId, "5");
    assert.equal(body.proposal.build_approval.approvedBy, "5");
    assert.equal(body.proposal.build_approval.action, "build_candidate");
    assert.equal(body.proposal.build_approval.resource, "workspace:5/capability:improvement_task_reliability");
    assert.deepEqual(body.proposal.build_approval.scopes, ["candidate:build"]);
  });
});

test("proposal build approval requires explicit confirmation and does not touch storage otherwise", async () => {
  let databaseTouched = false;
  const app = express();
  app.use(express.json());
  app.use("/api/self-improvement", createSelfImprovementRouter({
    pool: { async query() { databaseTouched = true; return { rows: [] }; } },
    authenticateToken: (req, _res, next) => { req.user = { id: 5 }; next(); },
    taskEngine: { getRuntimeState: () => ({ running: true }) },
    selfImprovementBuildWorker: { lifecycleRuntime: { async start() {} } }
  }));
  await withServer(app, async base => {
    const response = await fetch(base + "/api/self-improvement/proposals/proposal-1/approve-build", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({})
    });
    assert.equal(response.status, 428);
    assert.equal((await response.json()).code, "EXPLICIT_CONFIRMATION_REQUIRED");
    assert.equal(databaseTouched, false);
  });
});

test("proposal build approval is blocked by the autonomy emergency stop", async () => {
  const pool = {
    async query(sql) {
      if (sql.startsWith("SELECT id,user_id,target,build_status")) {
        return { rows: [{ id: "proposal-1", user_id: 5, target: "task reliability", build_status: "NOT_REQUESTED" }] };
      }
      throw new Error("approval must not be persisted");
    }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/self-improvement", createSelfImprovementRouter({
    pool,
    authenticateToken: (req, _res, next) => { req.user = { id: 5 }; next(); },
    taskEngine: { getRuntimeState: () => ({ running: true }) },
    selfImprovementBuildWorker: { lifecycleRuntime: { async start() {} } },
    emergencyStop: true
  }));
  await withServer(app, async base => {
    const response = await fetch(base + "/api/self-improvement/proposals/proposal-1/approve-build", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmCandidateBuild: true })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "EMERGENCY_STOP_ACTIVE");
  });
});
