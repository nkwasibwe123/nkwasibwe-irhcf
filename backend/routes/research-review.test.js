"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createResearchReviewRouter } = require("./research-review");

async function withServer(handler, verifyGitHubActionsToken = null, implementationApprovalService = null) {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  const repository = {
    async ingest(queue) { return { received: queue.tasks.length, inserted: queue.tasks.length, duplicates: 0 }; },
    async getCounts() { return { awaiting_review: 3, claimed: 1 }; }
  };
  app.use("/api/research-review", createResearchReviewRouter({
    repository,
    verifyGitHubActionsToken,
    implementationApprovalService,
    authenticateToken(req, _res, next) {
      req.user = { id: String(req.headers["x-test-user"] || ""), email: String(req.headers["x-test-email"] || "") };
      return next();
    },
    ownerUserId: "1200680182921081",
    ownerEmail: "owner@example.test",
    ingestToken: "high-entropy-test-ingest-token-123456789"
  }));
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  try {
    const address = server.address();
    await handler("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("research ingestion rejects non-owner sessions", async () => {
  await withServer(async base => {
    const response = await fetch(base + "/api/research-review/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "42" },
      body: JSON.stringify({ queue: { schema_version: 1, tasks: [] } })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "RESEARCH_REVIEW_OWNER_ONLY");
  });
});

test("research ingestion accepts the configured service bearer token", async () => {
  await withServer(async base => {
    const response = await fetch(base + "/api/research-review/ingest", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer high-entropy-test-ingest-token-123456789"
      },
      body: JSON.stringify({ queue: { schema_version: 1, tasks: [{ task_id: "x" }] } })
    });
    assert.equal(response.status, 202);
    const body = await response.json();
    assert.equal(body.agentsDispatched, false);
    assert.equal(body.productionChangeAllowed, false);
  });
});

test("research status is visible to the authenticated owner only", async () => {
  await withServer(async base => {
    const denied = await fetch(base + "/api/research-review/status", {
      headers: { "x-test-user": "42" }
    });
    assert.equal(denied.status, 403);
    const allowed = await fetch(base + "/api/research-review/status", {
      headers: { "x-test-user": "1200680182921081" }
    });
    assert.equal(allowed.status, 200);
    assert.deepEqual((await allowed.json()).queue, { awaiting_review: 3, claimed: 1 });
  });
});

test("research ingestion accepts only a verified GitHub Actions workflow identity", async () => {
  await withServer(async base => {
    const response = await fetch(base + "/api/research-review/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer signed-oidc-token" },
      body: JSON.stringify({ queue: { schema_version: 1, tasks: [{ task_id: "x" }] } })
    });
    assert.equal(response.status, 202);
    assert.equal((await response.json()).queuedForReview, true);
  }, async token => token === "signed-oidc-token"
    ? { verified: true, repository: "nkwasibwe123/nkwasibwe-irhcf" }
    : { verified: false });
});

test("only an authenticated owner session can approve Software Factory implementation", async () => {
  const approvals = [];
  const approvalService = {
    async approve(input) { approvals.push(input); return { status: "created", taskId: 42, reused: false }; }
  };
  await withServer(async base => {
    const oidcDenied = await fetch(base + "/api/research-review/" + "a".repeat(64) + "/approve-implementation", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer signed-oidc-token" },
      body: JSON.stringify({ approvalPhrase: "APPROVE_IMPLEMENTATION", scope: "Build the approved capability improvement." })
    });
    assert.equal(oidcDenied.status, 403);
    const ownerApproved = await fetch(base + "/api/research-review/" + "a".repeat(64) + "/approve-implementation", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "1200680182921081" },
      body: JSON.stringify({ approvalPhrase: "APPROVE_IMPLEMENTATION", scope: "Build the approved capability improvement." })
    });
    assert.equal(ownerApproved.status, 202);
    const body = await ownerApproved.json();
    assert.equal(body.candidateOnly, true);
    assert.equal(body.productionChanged, false);
    assert.equal(approvals.length, 1);
  }, async token => token === "signed-oidc-token" ? { verified: true } : { verified: false }, approvalService);
});

test("maps an authenticated owner email to the configured owner identity and database user", async () => {
  const approvals = [];
  const approvalService = {
    async approve(input) { approvals.push(input); return { status: "created", taskId: 43, reused: false }; }
  };
  await withServer(async base => {
    const response = await fetch(base + "/api/research-review/" + "b".repeat(64) + "/approve-implementation", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-test-user": "7",
        "x-test-email": "owner@example.test"
      },
      body: JSON.stringify({
        approvalPhrase: "APPROVE_IMPLEMENTATION",
        scope: "Build the independently reviewed candidate."
      })
    });
    assert.equal(response.status, 202);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].authenticatedOwnerId, "1200680182921081");
    assert.equal(approvals[0].userId, "7");
  }, null, approvalService);
});

test("research ingestion accepts the collector's direct review-queue JSON document", async () => {
  await withServer(async base => {
    const response = await fetch(base + "/api/research-review/ingest", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer signed-oidc-token" },
      body: JSON.stringify({
        schema_version: 1,
        tasks: [{ task_id: "direct-queue-task" }]
      })
    });
    assert.equal(response.status, 202);
    const body = await response.json();
    assert.equal(body.received, 1);
    assert.equal(body.queuedForReview, true);
  }, async token => token === "signed-oidc-token"
    ? { verified: true, repository: "nkwasibwe123/nkwasibwe-irhcf" }
    : { verified: false });
});
