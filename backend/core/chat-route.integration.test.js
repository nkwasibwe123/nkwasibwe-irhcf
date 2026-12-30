"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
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

async function waitForServer(port, child, getLogs, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  const url = `http://127.0.0.1:${port}`;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Backend exited before listening (code ${child.exitCode}). Logs:\n${getLogs()}`);
    }
    try {
      return await fetch(url + "/api/health");
    } catch {
      await delay(250);
    }
  }
  throw new Error(`Backend did not start within ${timeoutMs}ms. Logs:\n${getLogs()}`);
}

function parseSse(body) {
  return body.split("\n\n").filter(Boolean).map(frame => {
    const data = frame.split("\n").find(line => line.startsWith("data: "));
    assert.ok(data, "SSE frame must contain data");
    return JSON.parse(data.slice(6));
  });
}

test("real /api/chat enforces auth and streams a fail-closed zero-cost provider error", {
  skip: !process.env.DATABASE_URL && "DATABASE_URL is required for the PostgreSQL-backed HTTP integration test",
  timeout: 180000
}, async t => {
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
      IRHCF_LOCAL_LLM_BASE_URL: "",
      IRHCF_LOCAL_LLM_MODEL: "",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
      GROQ_API_KEY: "",
      OPENROUTER_API_KEY: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const collect = chunk => {
    logs = (logs + chunk.toString()).slice(-30000);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const exit = await Promise.race([
        once(child, "exit"),
        delay(17000).then(() => null)
      ]);
      if (!exit) {
        child.kill("SIGKILL");
        throw new Error(`Backend did not complete graceful shutdown. Logs:\\n${logs}`);
      }
      const [code, signal] = exit;
      assert.equal(code, 0, `Backend shutdown was not clean (signal=${signal}). Logs:\\n${logs}`);
    }
  });

  await waitForServer(port, child, () => logs);
  const baseUrl = `http://127.0.0.1:${port}`;
  const message = "Explain the water cycle in simple terms, including evaporation, condensation, and precipitation.";
  const jsonHeaders = { "Content-Type": "application/json" };

  const missingToken = await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ message })
  });
  assert.equal(missingToken.status, 401);
  assert.equal((await missingToken.json()).code, "AUTH_TOKEN_MISSING");

  const registration = await fetch(baseUrl + "/api/register", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      name: "IRHCF Integration Test",
      email: `irhcf-chat-e2e-${crypto.randomUUID()}@example.test`,
      password: "TestAccount!2026"
    })
  });
  const registrationBody = await registration.json();
  assert.equal(registration.status, 201, `registration failed: ${JSON.stringify(registrationBody)}\n${logs}`);
  assert.equal(typeof registrationBody.token, "string");
  const authorization = "Bearer " + registrationBody.token;

  const nonStreaming = await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: { ...jsonHeaders, Authorization: authorization },
    body: JSON.stringify({ message })
  });
  const nonStreamingBody = await nonStreaming.json();
  assert.equal(nonStreaming.status, 503, `expected fail-closed provider response: ${JSON.stringify(nonStreamingBody)}`);
  assert.equal(nonStreamingBody.success, false);
  assert.equal(nonStreamingBody.code, "ZERO_COST_PROVIDER_UNAVAILABLE");

  const streaming = await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: { ...jsonHeaders, Authorization: authorization },
    body: JSON.stringify({ message, stream: true })
  });
  assert.equal(streaming.status, 200);
  assert.match(streaming.headers.get("content-type"), /text\/event-stream/);
  const events = parseSse(await streaming.text());
  assert.equal(events[0].type, "ready");
  assert.equal(events.at(-1).type, "error");
  assert.equal(events.at(-1).code, "ZERO_COST_PROVIDER_UNAVAILABLE");
});
