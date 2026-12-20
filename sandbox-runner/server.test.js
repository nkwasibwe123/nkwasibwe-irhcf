"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { checkDockerRuntime } = require("./server");

const TOKEN = "test-only-runner-token";
let child;
let baseUrl;
let startupError = "";

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", error => error ? reject(error) : resolve()));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

before(async () => {
  const port = await unusedPort();
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [path.join(__dirname, "server.js")], {
    env: { ...process.env, PORT: String(port), IRHCF_SANDBOX_RUNNER_TOKEN: TOKEN, NODE_ENV: "test" },
    stdio: ["ignore", "ignore", "pipe"]
  });
  child.stderr.on("data", chunk => { startupError += chunk.toString("utf8").slice(0, 2000); });

  let ready = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(baseUrl + "/health");
      if (response.status === 200 || response.status === 503) {
        const body = await response.json();
        if (body?.runner === "irhcf-sandbox-runner") { ready = true; break; }
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!ready) {
    child.kill("SIGTERM");
    throw new Error("Runner did not start. " + startupError);
  }
});

after(() => {
  if (child && child.exitCode === null) child.kill("SIGTERM");
});

test("health endpoint reports runner identity without exposing secrets", async () => {
  const response = await fetch(baseUrl + "/health");
  assert.ok([200, 503].includes(response.status));
  const body = await response.json();
  assert.equal(body.runner, "irhcf-sandbox-runner");
  assert.equal(body.ok, response.status === 200);
  if (!body.ok) {
    assert.ok(["runner_token_not_configured", "docker_daemon_unavailable", "runner_image_unavailable", "runner_image_invalid"].includes(body.reason));
  }
});

test("execution endpoint rejects missing credentials", async () => {
  const response = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ protocolVersion: 1, command: "node --test", files: [{ name: "test.js", content: "" }] })
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
});

test("execution endpoint rejects commands outside the strict allowlist before Docker is invoked", async () => {
  const response = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ protocolVersion: 1, command: "sh -c 'echo unsafe'", files: [{ name: "test.js", content: "" }] })
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.passed, false);
  assert.match(body.stderr, /Invalid protocol or command/);
  assert.equal(body.isolation, "unverified");
});

test("execution endpoint rejects path traversal and non-string file contents", async () => {
  const send = payload => fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify(payload)
  });
  const traversal = await send({
    protocolVersion: 1, command: "node --test",
    files: [{ name: "../escape.js", content: "x" }]
  });
  assert.equal(traversal.status, 400);
  assert.match((await traversal.json()).stderr, /Unsafe or duplicate filename/);

  const wrongType = await send({
    protocolVersion: 1, command: "node --test",
    files: [{ name: "test.js", content: { unexpected: true } }]
  });
  assert.equal(wrongType.status, 400);
  assert.match((await wrongType.json()).stderr, /File content must be a string/);
});

test("execution endpoint rejects duplicate filenames", async () => {
  const response = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({
      protocolVersion: 1, command: "node --test",
      files: [{ name: "same.js", content: "one" }, { name: "same.js", content: "two" }]
    })
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).stderr, /Unsafe or duplicate filename/);
});


test("sandbox is not ready without a bearer token", async () => {
  let calls = 0;
  const result = await checkDockerRuntime({
    token: "",
    runCommand: async () => { calls += 1; return { ok: true, output: "ok" }; }
  });
  assert.deepEqual(result, { ready: false, reason: "runner_token_not_configured" });
  assert.equal(calls, 0);
});

test("sandbox is not ready when Docker daemon is unavailable", async () => {
  const calls = [];
  const result = await checkDockerRuntime({
    token: "test-token",
    runCommand: async (...args) => { calls.push(args); return { ok: false, output: "" }; }
  });
  assert.deepEqual(result, { ready: false, reason: "docker_daemon_unavailable" });
  assert.equal(calls.length, 1);
});

test("sandbox is not ready when execution image is missing", async () => {
  let count = 0;
  const result = await checkDockerRuntime({
    token: "test-token",
    runCommand: async () => (++count === 1
      ? { ok: true, output: "27.4.0" }
      : { ok: false, output: "" })
  });
  assert.deepEqual(result, { ready: false, reason: "runner_image_unavailable" });
  assert.equal(count, 2);
});

test("sandbox is ready only when token, daemon and image are available", async () => {
  const commands = [];
  const result = await checkDockerRuntime({
    token: "test-token",
    image: "irhcf-sandbox:latest",
    runCommand: async (command, args) => {
      commands.push([command, args]);
      return { ok: true, output: args[0] === "info" ? "27.4.0" : "sha256:abc" };
    }
  });
  assert.deepEqual(result, { ready: true, reason: null });
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], ["docker", ["info", "--format", "{{.ServerVersion}}"]]);
});

test("sandbox rejects unsafe image references", async () => {
  const result = await checkDockerRuntime({
    token: "test-token",
    image: "../../host",
    runCommand: async () => { throw new Error("must not execute"); }
  });
  assert.deepEqual(result, { ready: false, reason: "runner_image_invalid" });
});
