"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

function fetchWithTimeout(url, options = {}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(5000) });
}
const {
  createWorkflowBridgeRouter,
  ensureWorkflowBridgeSchema,
  bearerTokenMatches,
  buildVerificationSummary
} = require("./workflow-bridge");

test("bearer token comparison rejects missing and incorrect credentials", () => {
  assert.equal(bearerTokenMatches("Bearer correct-secret", "correct-secret"), true);
  assert.equal(bearerTokenMatches("Bearer wrong-secret", "correct-secret"), false);
  assert.equal(bearerTokenMatches("", "correct-secret"), false);
  assert.equal(bearerTokenMatches("Bearer correct-secret", ""), false);
});

test("completion summary fails closed when requirement counts or evidence are incomplete", () => {
  const verification = {
    verified: true,
    requirementCoverage: {
      verified: true,
      summary: { required: 3, implemented: 2, blocked: [], missing: [], invalidEvidence: [] }
    }
  };
  const result = buildVerificationSummary({ status: "COMPLETED" }, verification);
  assert.equal(result.verified, false);
  assert.equal(result.requirementCoverage.verified, false);
});

test("completion summary fails closed when requirement evidence summary is absent", () => {
  const result = buildVerificationSummary({ status: "COMPLETED" }, {
    verified: true,
    requirementCoverage: { verified: true }
  });
  assert.equal(result.verified, false);
});

test("completion summary requires both task completion and full requirement verification", () => {
  const verification = {
    verified: true,
    reason: "Verified",
    requirementCoverage: {
      verified: true,
      reason: "Every requirement is implemented.",
      summary: { required: 4, implemented: 4, blocked: [], missing: [], invalidEvidence: [] }
    }
  };
  assert.deepEqual(
    buildVerificationSummary({ status: "COMPLETED" }, verification),
    {
      verified: true,
      reason: "Verified",
      requirementCoverage: {
        verified: true,
        reason: "Every requirement is implemented.",
        total: 4,
        implemented: 4,
        blocked: 0,
        missing: 0,
        invalidEvidence: 0
      }
    }
  );
  assert.equal(buildVerificationSummary({ status: "COMPLETED" }, {
    ...verification,
    requirementCoverage: { ...verification.requirementCoverage, verified: false }
  }).verified, false);
  assert.equal(buildVerificationSummary({ status: "RUNNING" }, verification).verified, false);
});

async function createHarness() {
  const idempotency = new Map();
  const tasks = new Map();
  const verificationByTask = new Map();
  let nextTaskId = 41;
  let createCount = 0;
  const sql = value => String(value).replace(/\s+/g, " ").trim().toUpperCase();

  const pool = {
    async connect() {
      return {
        async query(statement, params = []) {
          const query = sql(statement);
          if (query === "BEGIN" || query === "COMMIT" || query === "ROLLBACK") return { rows: [] };
          if (query.startsWith("INSERT INTO IRHCF_WORKFLOW_TASK_REQUESTS")) {
            const key = params[0] + ":" + params[1];
            if (!idempotency.has(key)) idempotency.set(key, { user_id: params[2], task_id: null });
            return { rows: [] };
          }
          if (query.startsWith("SELECT USER_ID, TASK_ID FROM IRHCF_WORKFLOW_TASK_REQUESTS")) {
            const row = idempotency.get(params[0] + ":" + params[1]);
            return { rows: row ? [{ ...row }] : [] };
          }
          if (query.startsWith("UPDATE IRHCF_WORKFLOW_TASK_REQUESTS")) {
            const row = idempotency.get(params[0] + ":" + params[1]);
            if (row) row.task_id = params[2];
            return { rows: [] };
          }
          throw new Error("Unexpected client query: " + query);
        },
        release() {}
      };
    },
    async query(statement, params = []) {
      const query = sql(statement);
      if (query.startsWith("SELECT OUTPUT->'VERIFICATION' AS VERIFICATION FROM TASK_RUNS")) {
        const verification = verificationByTask.get(Number(params[0])) || null;
        return { rows: verification ? [{ verification }] : [] };
      }
      throw new Error("Unexpected pool query: " + query);
    }
  };

  const engine = {
    async createTask({ userId, task }) {
      createCount += 1;
      const created = { id: nextTaskId++, user_id: userId, task, status: "PLANNED", progress: 0 };
      tasks.set(created.id, created);
      return created;
    },
    async getTask(taskId, userId) {
      const task = tasks.get(Number(taskId));
      return task && String(task.user_id) === String(userId) ? task : null;
    }
  };

  const app = express();
  app.use(express.json());
  app.use("/bridge", createWorkflowBridgeRouter({
    pool,
    engine,
    tokenProvider: () => "unit-test-bridge-secret-1234567890"
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  const baseUrl = "http://127.0.0.1:" + address.port + "/bridge";

  return {
    baseUrl,
    server,
    tasks,
    verificationByTask,
    get createCount() { return createCount; }
  };
}

test("bridge creates one task for repeated requestId and prevents cross-account reuse", async t => {
  const harness = await createHarness();
  t.after(() => new Promise(resolve => {
    harness.server.closeAllConnections?.();
    harness.server.close(resolve);
  }));
  const headers = {
    "content-type": "application/json",
    connection: "close",
    authorization: "Bearer unit-test-bridge-secret-1234567890"
  };
  const body = { requestId: "req-unique-001", userId: "user-1", task: "Build a test project" };

  const first = await fetchWithTimeout(harness.baseUrl + "/v1/tasks", {
    method: "POST", headers, body: JSON.stringify(body)
  });
  const firstBody = await first.json();
  assert.equal(first.status, 201);
  assert.equal(firstBody.created, true);

  const duplicate = await fetchWithTimeout(harness.baseUrl + "/v1/tasks", {
    method: "POST", headers, body: JSON.stringify({ ...body, task: "A changed retry payload" })
  });
  const duplicateBody = await duplicate.json();
  assert.equal(duplicate.status, 200);
  assert.equal(duplicateBody.created, false);
  assert.equal(duplicateBody.taskId, firstBody.taskId);
  assert.equal(harness.createCount, 1);

  const otherAccount = await fetchWithTimeout(harness.baseUrl + "/v1/tasks", {
    method: "POST", headers, body: JSON.stringify({ ...body, userId: "user-2" })
  });
  const otherAccountBody = await otherAccount.json();
  assert.equal(otherAccount.status, 201);
  assert.notEqual(otherAccountBody.taskId, firstBody.taskId);
  assert.equal(harness.createCount, 2);

  const otherAccountRetry = await fetchWithTimeout(harness.baseUrl + "/v1/tasks", {
    method: "POST", headers, body: JSON.stringify({ ...body, userId: "user-2", task: "Changed retry payload" })
  });
  assert.equal(otherAccountRetry.status, 200);
  assert.equal((await otherAccountRetry.json()).taskId, otherAccountBody.taskId);
  assert.equal(harness.createCount, 2);
});

test("bridge requires authentication and only exposes verified task summaries", async t => {
  const harness = await createHarness();
  t.after(() => new Promise(resolve => harness.server.close(resolve)));
  const unauthenticated = await fetchWithTimeout(harness.baseUrl + "/v1/tasks", {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close" },
    body: JSON.stringify({ requestId: "req-unique-002", userId: "user-1", task: "Do work" })
  });
  assert.equal(unauthenticated.status, 401);

  const headers = {
    "content-type": "application/json",
    authorization: "Bearer unit-test-bridge-secret-1234567890"
  };
  const created = await fetchWithTimeout(harness.baseUrl + "/v1/tasks", {
    method: "POST", headers,
    body: JSON.stringify({ requestId: "req-unique-003", userId: "user-1", task: "Do work" })
  });
  const createdBody = await created.json();
  const task = harness.tasks.get(createdBody.taskId);
  task.status = "COMPLETED";
  task.progress = 100;
  task.result = "must not be exposed";
  harness.verificationByTask.set(task.id, {
    verified: true,
    reason: "All requirements passed.",
    requirementCoverage: {
      verified: true,
      reason: "Every requirement is implemented.",
      summary: { required: 2, implemented: 2, blocked: [], missing: [], invalidEvidence: [] }
    }
  });

  const status = await fetchWithTimeout(harness.baseUrl + "/v1/tasks/" + task.id + "?userId=user-1", { headers });
  const statusBody = await status.json();
  assert.equal(status.status, 200);
  assert.equal(statusBody.task.verification.verified, true);
  assert.equal(statusBody.task.verification.requirementCoverage.total, 2);
  assert.equal(JSON.stringify(statusBody).includes("must not be exposed"), false);

  const otherUser = await fetchWithTimeout(harness.baseUrl + "/v1/tasks/" + task.id + "?userId=user-2", { headers });
  assert.equal(otherUser.status, 404);
});

test("schema setup creates durable idempotency table and index", async () => {
  const statements = [];
  await ensureWorkflowBridgeSchema({
    async query(statement) { statements.push(statement); return { rows: [] }; }
  });
  assert.equal(statements.length, 2);
  assert.match(statements[0], /PRIMARY KEY \(provider, request_id\)/);
  assert.match(statements[1], /CREATE INDEX IF NOT EXISTS/);
});
