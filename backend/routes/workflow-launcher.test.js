"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createWorkflowLauncherRouter, normalizeRequest } = require("./workflow-launcher");

async function harness({ env = {}, fetchImpl, identity = { id: "db-user-7" } } = {}) {
  const app = express();
  app.use(express.json());
  const authenticateToken = (req, res, next) => {
    req.user = identity;
    next();
  };
  app.use("/api/workflows", createWorkflowLauncherRouter({
    authenticateToken,
    env,
    fetchImpl: fetchImpl || (async () => new Response(JSON.stringify({ id: "frn-test-123", status: "pending" }), {
      status: 202,
      headers: { "content-type": "application/json" }
    }))
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  return {
    server,
    url: `http://127.0.0.1:${server.address().port}/api/workflows/runs`
  };
}

const validBody = {
  requestId: "req-100",
  description: "Create a small project",
  requirements: [{ id: "R1", text: "Build the API" }]
};

test("normalizes valid requests and rejects duplicate or empty requirements", () => {
  assert.equal(normalizeRequest(validBody).requirements.length, 1);
  assert.throws(() => normalizeRequest({ ...validBody, requirements: [
    { id: "R1", text: "one" }, { id: "R1", text: "two" }
  ] }), /unique valid id/);
  assert.throws(() => normalizeRequest({ ...validBody, requirements: [] }), /between 1 and 100/);
});

test("launcher derives userId from authenticated identity and uses provider idempotency", async t => {
  let sent;
  const h = await harness({
    env: { RENDER_API_KEY: "secret-not-returned", IRHCF_RENDER_FLOW_SLUG: "irhcf-project/execute_project_with_irhcf" },
    fetchImpl: async (url, options) => {
      sent = { url, options, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ id: "frn-test-123", status: "pending" }), {
        status: 202, headers: { "content-type": "application/json" }
      });
    }
  });
  t.after(() => new Promise(resolve => h.server.close(resolve)));

  const response = await fetch(h.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...validBody, userId: "attacker-selected-user" })
  });
  const result = await response.json();
  assert.equal(response.status, 202);
  assert.equal(result.runId, "frn-test-123");
  assert.equal(sent.url, "https://api.render.com/v1/flow-runs");
  assert.equal(Array.isArray(sent.body.input), true);
  assert.equal(sent.body.input.length, 1);
  assert.equal(sent.body.input[0].userId, "db-user-7");
  assert.equal(sent.body.input[0].userId === "attacker-selected-user", false);
  assert.equal(sent.body.idempotencyKey, "irhcf:db-user-7:req-100");
  assert.equal(sent.options.headers.authorization, "Bearer secret-not-returned");
  assert.equal(JSON.stringify(result).includes("secret-not-returned"), false);
});

test("status endpoint returns only the authenticated account's run", async t => {
  let requestedUrl;
  const h = await harness({
    env: { RENDER_API_KEY: "secret-not-returned" },
    fetchImpl: async url => {
      requestedUrl = url;
      return new Response(JSON.stringify({
        id: "frn-owned123",
        status: "succeeded",
        startedAt: "2026-12-20T10:00:00Z",
        completedAt: "2026-12-20T10:01:00Z",
        input: [{ userId: "db-user-7" }],
        results: [{ success: true, taskId: 12 }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  t.after(() => new Promise(resolve => h.server.close(resolve)));
  const response = await fetch(h.url + "/frn-owned123");
  const result = await response.json();
  assert.equal(requestedUrl, "https://api.render.com/v1/flow-runs/frn-owned123");
  assert.equal(response.status, 200);
  assert.equal(result.run.status, "succeeded");
  assert.deepEqual(result.run.result, [{ success: true, taskId: 12 }]);
  assert.equal(JSON.stringify(result).includes("secret-not-returned"), false);
});

test("status endpoint hides another account's run as not found", async t => {
  const h = await harness({
    env: { RENDER_API_KEY: "secret" },
    fetchImpl: async () => new Response(JSON.stringify({
      id: "frn-other123",
      status: "running",
      input: [{ userId: "some-other-account" }]
    }), { status: 200, headers: { "content-type": "application/json" } })
  });
  t.after(() => new Promise(resolve => h.server.close(resolve)));
  const response = await fetch(h.url + "/frn-other123");
  const result = await response.json();
  assert.equal(response.status, 404);
  assert.equal(result.code, "WORKFLOW_RUN_NOT_FOUND");
});

test("status endpoint validates run IDs and does not call provider", async t => {
  const h = await harness({
    env: { RENDER_API_KEY: "secret" },
    fetchImpl: async () => { throw new Error("provider must not be called"); }
  });
  t.after(() => new Promise(resolve => h.server.close(resolve)));
  const response = await fetch(h.url + "/not-a-run-id");
  assert.equal(response.status, 400);
});

test("launcher fails closed when Render credentials are absent", async t => {
  const h = await harness();
  t.after(() => new Promise(resolve => h.server.close(resolve)));
  const response = await fetch(h.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(validBody)
  });
  const result = await response.json();
  assert.equal(response.status, 503);
  assert.equal(result.code, "WORKFLOW_LAUNCHER_DISABLED");
});


test("launcher rejects requests without a database-backed account identity", async t => {
  const h = await harness({
    identity: null,
    env: { RENDER_API_KEY: "secret", IRHCF_RENDER_FLOW_SLUG: "irhcf-project/execute_project_with_irhcf" },
    fetchImpl: async () => { throw new Error("provider must not be called"); }
  });
  t.after(() => new Promise(resolve => h.server.close(resolve)));
  const response = await fetch(h.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(validBody)
  });
  const result = await response.json();
  assert.equal(response.status, 401);
  assert.equal(result.code, "WORKFLOW_AUTH_IDENTITY_MISSING");
});

test("launcher does not expose provider error bodies", async t => {
  const h = await harness({
    env: { RENDER_API_KEY: "secret", IRHCF_RENDER_FLOW_SLUG: "irhcf-project/execute_project_with_irhcf" },
    fetchImpl: async () => new Response("private provider detail", { status: 403 })
  });
  t.after(() => new Promise(resolve => h.server.close(resolve)));
  const response = await fetch(h.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(validBody)
  });
  const result = await response.json();
  assert.equal(response.status, 502);
  assert.equal(JSON.stringify(result).includes("private provider detail"), false);
});
