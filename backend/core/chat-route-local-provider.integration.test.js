"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const crypto = require("node:crypto");

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function startLocalModelMock() {
  const answer = "The water cycle moves water through evaporation, condensation, and precipitation.";
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    try {
      const payload = await readJson(req);
      if (payload.stream === true) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache"
        });
        const chunks = ["The water cycle moves water ", "through evaporation, condensation, and precipitation."];
        for (let index = 0; index < chunks.length; index += 1) {
          res.write("data: " + JSON.stringify({
            choices: [{ delta: { content: chunks[index] }, finish_reason: index === chunks.length - 1 ? "stop" : null }]
          }) + "\n\n");
        }
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        model: "irhcf-test-local",
        choices: [{ message: { role: "assistant", content: answer }, finish_reason: "stop" }]
      }));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid mock request" } }));
    }
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({ server, answer })));
}

async function waitForBackend(port, child, getLogs, timeoutMs = 120000) {
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Backend exited before listening (code ${child.exitCode}). Logs:\\n${getLogs()}`);
    }
    try { return await fetch(url + "/api/health"); }
    catch { await delay(250); }
  }
  throw new Error(`Backend did not start within ${timeoutMs}ms. Logs:\\n${getLogs()}`);
}

function parseSse(body) {
  return body.split("\n\n").filter(Boolean).map(frame => {
    const data = frame.split("\n").find(line => line.startsWith("data: "));
    assert.ok(data, "SSE frame must contain data");
    return JSON.parse(data.slice(6));
  });
}

test("real /api/chat completes JSON and SSE turns through the local zero-cost provider adapter", {
  skip: !process.env.DATABASE_URL && "DATABASE_URL is required for the PostgreSQL-backed HTTP integration test",
  timeout: 180000
}, async t => {
  const mock = await startLocalModelMock();
  t.after(() => new Promise(resolve => mock.server.close(resolve)));

  const port = await reservePort();
  const jwtSecret = crypto.randomBytes(32).toString("hex");
  const backendDir = path.resolve(__dirname, "..");
  let logs = "";
  const child = spawn(process.execPath, ["server.js"], {
    cwd: backendDir,
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      DATABASE_URL: process.env.DATABASE_URL,
      JWT_SECRET: jwtSecret,
      IRHCF_ZERO_COST_MODE: "true",
      IRHCF_LOCAL_LLM_BASE_URL: `http://127.0.0.1:${mock.server.address().port}/v1`,
      IRHCF_LOCAL_LLM_MODEL: "irhcf-test-local",
      IRHCF_LOCAL_LLM_NO_THINK: "true",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
      GROQ_API_KEY: "",
      OPENROUTER_API_KEY: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const collect = chunk => { logs = (logs + chunk.toString()).slice(-30000); };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const exit = await Promise.race([once(child, "exit"), delay(17000).then(() => null)]);
      if (!exit) {
        child.kill("SIGKILL");
        throw new Error(`Backend did not complete graceful shutdown. Logs:\\n${logs}`);
      }
      const [code, signal] = exit;
      assert.equal(code, 0, `Backend shutdown was not clean (signal=${signal}). Logs:\\n${logs}`);
    }
  });

  await waitForBackend(port, child, () => logs);
  const baseUrl = `http://127.0.0.1:${port}`;
  const jsonHeaders = { "Content-Type": "application/json" };
  const registration = await fetch(baseUrl + "/api/register", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      name: "IRHCF Local Model Test",
      email: `irhcf-local-chat-${crypto.randomUUID()}@example.test`,
      password: "TestAccount!2026"
    })
  });
  const registrationBody = await registration.json();
  assert.equal(registration.status, 201, `registration failed: ${JSON.stringify(registrationBody)}\\n${logs}`);
  const authorization = "Bearer " + registrationBody.token;
  const message = "Explain the water cycle in simple terms, including evaporation, condensation, and precipitation.";

  const normal = await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: { ...jsonHeaders, Authorization: authorization },
    body: JSON.stringify({ message })
  });
  const normalBody = await normal.json();
  assert.equal(normal.status, 200, `chat failed: ${JSON.stringify(normalBody)}`);
  assert.equal(normalBody.success, true);
  assert.match(normalBody.response?.content || "", /water cycle/i);

  const streaming = await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: { ...jsonHeaders, Authorization: authorization },
    body: JSON.stringify({ message, stream: true })
  });
  assert.equal(streaming.status, 200);
  assert.match(streaming.headers.get("content-type"), /text\/event-stream/);
  const events = parseSse(await streaming.text());
  assert.equal(events[0].type, "ready");
  assert.ok(events.some(event => event.type === "delta" && /water cycle/i.test(event.text)));
  assert.equal(events.at(-1).type, "final");
  assert.equal(events.at(-1).data.success, true);
  assert.match(events.at(-1).data.response?.content || "", /water cycle/i);
});
