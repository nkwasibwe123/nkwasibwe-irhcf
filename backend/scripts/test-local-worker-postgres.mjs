import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const { Pool } = require("pg");
const { createLocalWorkerRouter, ensureLocalWorkerSchema } = require("../routes/local-worker-routes");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
  const app = express();
  app.use(express.json());
  const authenticateToken = (req, res, next) => {
    const userId = Number(req.headers["x-test-user"]);
    if (![101, 202].includes(userId)) return res.status(401).json({ error: "Test authentication required." });
    req.user = { id: userId };
    next();
  };
  let server;
  try {
    await pool.query("DROP TABLE IF EXISTS local_ai_workers CASCADE");
    await pool.query("DROP TABLE IF EXISTS tasks CASCADE");
    await pool.query("DROP TABLE IF EXISTS users CASCADE");
    await pool.query("CREATE TABLE users(id INTEGER PRIMARY KEY)");
    await pool.query("INSERT INTO users(id) VALUES(101),(202)");
    await pool.query(`CREATE TABLE tasks(
      id BIGSERIAL PRIMARY KEY, user_id INTEGER NOT NULL, task TEXT NOT NULL,
      status TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      next_run_at TIMESTAMP, attempts INTEGER NOT NULL DEFAULT 0, worker_id TEXT, locked_at TIMESTAMP,
      started_at TIMESTAMP, progress NUMERIC NOT NULL DEFAULT 0, progress_message TEXT,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, completed_at TIMESTAMP,
      result TEXT, error TEXT
    )`);
    await ensureLocalWorkerSchema(pool);
    app.use("/api/local-workers", createLocalWorkerRouter({ pool, authenticateToken }));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + server.address().port + "/api/local-workers";
    const post = async (path, userId, body = {}, token) => {
      const response = await fetch(base + path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": String(userId), ...(token ? { authorization: "Bearer " + token } : {}) },
        body: JSON.stringify(body)
      });
      const data = await response.json();
      return { status: response.status, data };
    };
    const enqueue = async (userId, task) => {
      const result = await post("/enqueue", userId, { task });
      assert.equal(result.status, 201, JSON.stringify(result.data));
      return result.data.task.id;
    };
    const register = async userId => {
      const result = await post("/register", userId, { label: "PostgreSQL integration phone" });
      assert.equal(result.status, 201, JSON.stringify(result.data));
      return result.data.token;
    };

    const user101TaskA = await enqueue(101, "User 101 task A");
    const user101TaskB = await enqueue(101, "User 101 task B");
    const user202Task = await enqueue(202, "User 202 private task");
    const [registrationA, registrationB] = await Promise.all([register(101), register(101)]);
    const active101 = await pool.query("SELECT COUNT(*)::int AS count FROM local_ai_workers WHERE user_id=101 AND revoked_at IS NULL");
    assert.equal(active101.rows[0].count, 1, "Concurrent registrations must leave exactly one active credential.");
    const authA = await post("/heartbeat", 101, {}, registrationA);
    const authB = await post("/heartbeat", 101, {}, registrationB);
    assert.deepEqual([authA.status, authB.status].sort(), [200, 401], "Exactly one concurrently rotated token must remain valid.");
    const token101 = authA.status === 200 ? registrationA : registrationB;
    const token202 = await register(202);

    // Two simultaneous claims must lock distinct rows; SKIP LOCKED prevents duplicate ownership.
    const simultaneous = await Promise.all([
      post("/claim", 101, {}, token101),
      post("/claim", 101, {}, token101)
    ]);
    assert.ok(simultaneous.every(item => item.status === 200), JSON.stringify(simultaneous));
    const claimed101 = simultaneous.map(item => item.data.task?.id).filter(Boolean);
    assert.equal(claimed101.length, 2, "Both user 101 tasks should be claimed.");
    assert.deepEqual([...claimed101].sort((a, b) => a - b), [user101TaskA, user101TaskB].sort((a, b) => a - b));
    assert.equal(new Set(claimed101).size, 2, "Concurrent claims must not duplicate a task.");

    const noCrossAccountTask = await post("/claim", 101, {}, token101);
    assert.equal(noCrossAccountTask.status, 200);
    assert.equal(noCrossAccountTask.data.task, null, "User 101 must not claim user 202 work.");

    const claimed202 = await post("/claim", 202, {}, token202);
    assert.equal(claimed202.status, 200);
    assert.equal(claimed202.data.task.id, user202Task);

    const crossAccountComplete = await post("/" + user202Task + "/complete", 101, { result: "unauthorized" }, token101);
    assert.equal(crossAccountComplete.status, 409, "A worker must not complete another account's task.");

    const complete101 = await post("/" + claimed101[0] + "/complete", 101, { result: "Verified local PostgreSQL result." }, token101);
    assert.equal(complete101.status, 200);
    const persisted = await pool.query("SELECT status,result FROM tasks WHERE id=$1 AND user_id=101", [claimed101[0]]);
    assert.equal(persisted.rows[0].status, "COMPLETED");
    assert.equal(persisted.rows[0].result, "Verified local PostgreSQL result.");

    console.log("PASS: real PostgreSQL schema and worker registration");
    console.log("PASS: concurrent SKIP LOCKED claims return distinct tasks");
    console.log("PASS: queue claims and completion are isolated by account");
    console.log("PASS: task completion is durably persisted");
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.query("DROP TABLE IF EXISTS local_ai_workers CASCADE").catch(() => {});
    await pool.query("DROP TABLE IF EXISTS tasks CASCADE").catch(() => {});
    await pool.query("DROP TABLE IF EXISTS users CASCADE").catch(() => {});
    await pool.end();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
