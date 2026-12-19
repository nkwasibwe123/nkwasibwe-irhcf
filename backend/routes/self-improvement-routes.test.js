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
