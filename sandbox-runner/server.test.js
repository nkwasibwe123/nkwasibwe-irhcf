"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");

const TOKEN = "test-only-runner-token";
const ATTESTATION_SECRET = "test-attestation-secret-with-at-least-32-characters";
const REQUEST_ID = "123e4567-e89b-42d3-a456-426614174000";
let child;
let baseUrl;
let startupError = "";
let fakeDockerDir;

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", error => error ? reject(error) : resolve()));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

before(async () => {
  const port = await unusedPort();
  fakeDockerDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-fake-docker-"));
  const dockerPath = path.join(fakeDockerDir, "docker");
  await fs.writeFile(dockerPath, "#!/bin/sh\necho fake-docker-ready\n", { mode: 0o755 });
  await fs.chmod(dockerPath, 0o755);
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [path.join(__dirname, "server.js")], {
    env: { ...process.env, PORT: String(port), IRHCF_SANDBOX_RUNNER_TOKEN: TOKEN, IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: ATTESTATION_SECRET, IRHCF_SANDBOX_EXECUTION_ENABLED: "true", IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true", IRHCF_SANDBOX_IMAGE: "irhcf-sandbox:test", PATH: fakeDockerDir + path.delimiter + (process.env.PATH || ""), NODE_ENV: "test" },
    stdio: ["ignore", "ignore", "pipe"]
  });
  child.stderr.on("data", chunk => { startupError += chunk.toString("utf8").slice(0, 2000); });

  let ready = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(baseUrl + "/health");
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!ready) {
    child.kill("SIGTERM");
    throw new Error("Runner did not start. " + startupError);
  }
});

after(async () => {
  if (child && child.exitCode === null) child.kill("SIGTERM");
  if (fakeDockerDir) await fs.rm(fakeDockerDir, { recursive: true, force: true });
});

test("health endpoint reports runner identity without exposing secrets", async () => {
  const response = await fetch(baseUrl + "/health");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, ready: false, controlPlaneReady: true, executionVerified: false,
    executionEnabled: true, runner: "irhcf-sandbox-runner",
    attestationProtocol: "hmac-sha256-v2",
    reason: "Docker control plane is reachable; a completed isolated container execution has not yet been verified."
  });
});

test("runner refuses execution when zero-cost confirmation is absent", async () => {
  const port = await unusedPort();
  const probe = spawn(process.execPath, [path.join(__dirname, "server.js")], {
    env: {
      ...process.env, PORT: String(port),
      IRHCF_SANDBOX_RUNNER_TOKEN: TOKEN,
      IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: ATTESTATION_SECRET,
      IRHCF_SANDBOX_EXECUTION_ENABLED: "true",
      IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "false",
      IRHCF_SANDBOX_IMAGE: "irhcf-sandbox:test",
      PATH: fakeDockerDir + path.delimiter + (process.env.PATH || ""),
      NODE_ENV: "test"
    },
    stdio: ["ignore", "ignore", "ignore"]
  });
  try {
    let health;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { health = await fetch(`http://127.0.0.1:${port}/health`); if (health) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(health);
    assert.equal((await health.json()).ready, false);
    const response = await fetch(`http://127.0.0.1:${port}/v1/execute`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({ protocolVersion: 2, requestId: REQUEST_ID, command: "node --test", files: [{ name: "test.js", content: "" }] })
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "sandbox_execution_disabled" });
  } finally {
    probe.kill("SIGTERM");
  }
});

test("runner waits for Docker daemon confirmation after guest timeout", async () => {
  const port = await unusedPort();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-timeout-docker-"));
  const dockerPath = path.join(tempDir, "docker");
  const script = [
    "#!/bin/sh",
    'case "$1" in',
    "  info) echo fake-engine ;;",
    "  image) echo fake-image ;;",
    "  run) sleep 4 ;;",
    "  ps) echo fake-container-id ;;",
    "  kill) sleep 1.2; echo fake-container-id ;;",
    "  *) exit 0 ;;",
    "esac",
    ""
  ].join("\n");
  await fs.writeFile(dockerPath, script, { mode: 0o755 });
  await fs.chmod(dockerPath, 0o755);
  const probe = spawn(process.execPath, [path.join(__dirname, "server.js")], {
    env: {
      ...process.env, PORT: String(port),
      IRHCF_SANDBOX_RUNNER_TOKEN: TOKEN,
      IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: ATTESTATION_SECRET,
      IRHCF_SANDBOX_EXECUTION_ENABLED: "true",
      IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true",
      IRHCF_SANDBOX_IMAGE: "irhcf-sandbox:test",
      PATH: tempDir + path.delimiter + (process.env.PATH || ""),
      NODE_ENV: "test"
    },
    stdio: ["ignore", "ignore", "ignore"]
  });
  const url = "http://127.0.0.1:" + port;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { const response = await fetch(url + "/health"); if (response.ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true);
    const started = Date.now();
    const response = await fetch(url + "/v1/execute", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({
        protocolVersion: 2, requestId: crypto.randomUUID(), command: "node --test",
        timeoutMs: 1000, files: [{ name: "test.js", content: "" }]
      })
    });
    const elapsed = Date.now() - started;
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.timedOut, true);
    assert.equal(result.exitCode, 124);
    assert.equal(result.passed, false);
    assert.ok(elapsed >= 1900, "response must wait for the Docker kill confirmation");
  } finally {
    probe.kill("SIGTERM");
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("runner reserves capacity before concurrent Docker readiness probes", async () => {
  const port = await unusedPort();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-capacity-docker-"));
  const dockerPath = path.join(tempDir, "docker");
  const script = [
    "#!/bin/sh",
    'case "$1" in',
    "  info) echo fake-engine ;;",
    "  image) echo fake-image ;;",
    "  run) sleep 3 ;;",
    "  *) exit 0 ;;",
    "esac",
    ""
  ].join("\n");
  await fs.writeFile(dockerPath, script, { mode: 0o755 });
  const probe = spawn(process.execPath, [path.join(__dirname, "server.js")], {
    env: {
      ...process.env, PORT: String(port),
      IRHCF_SANDBOX_RUNNER_TOKEN: TOKEN,
      IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: ATTESTATION_SECRET,
      IRHCF_SANDBOX_EXECUTION_ENABLED: "true",
      IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true",
      IRHCF_SANDBOX_IMAGE: "irhcf-sandbox:test",
      IRHCF_SANDBOX_MAX_CONCURRENT_RUNS: "1",
      PATH: tempDir + path.delimiter + (process.env.PATH || ""),
      NODE_ENV: "test"
    },
    stdio: ["ignore", "ignore", "ignore"]
  });
  const url = "http://127.0.0.1:" + port;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { const response = await fetch(url + "/health"); if (response.ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true);
    const send = requestId => fetch(url + "/v1/execute", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({
        protocolVersion: 2, requestId, command: "node --test",
        timeoutMs: 10000, files: [{ name: "test.js", content: "" }]
      })
    });
    const firstPromise = send(crypto.randomUUID());
    await new Promise(resolve => setTimeout(resolve, 30));
    const second = await send(crypto.randomUUID());
    assert.equal(second.status, 429);
    assert.equal((await second.json()).error, "runner_at_capacity");
    const first = await firstPromise;
    assert.equal(first.status, 200);
  } finally {
    probe.kill("SIGTERM");
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("execution endpoint binds responses to request IDs and rejects malformed IDs", async () => {
  const valid = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ protocolVersion: 2, requestId: REQUEST_ID, command: "node --test", files: [{ name: "test.js", content: "" }] })
  });
  assert.equal(valid.status, 200);
  const result = await valid.json();
  assert.equal(result.requestId, REQUEST_ID);
  const duplicate = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ protocolVersion: 2, requestId: REQUEST_ID, command: "node --test", files: [{ name: "test.js", content: "" }] })
  });
  assert.equal(duplicate.status, 409);
  assert.match((await duplicate.json()).stderr, /Duplicate request ID/);
  const replayed = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ protocolVersion: 2, requestId: "not-a-uuid", command: "node --test", files: [{ name: "test.js", content: "" }] })
  });
  assert.equal(replayed.status, 400);
  assert.equal((await replayed.json()).passed, false);
});

test("execution endpoint rejects missing credentials", async () => {
  const response = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ protocolVersion: 2, requestId: REQUEST_ID, command: "node --test", files: [{ name: "test.js", content: "" }] })
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
});

test("execution endpoint rejects commands outside the strict allowlist before Docker is invoked", async () => {
  const response = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ protocolVersion: 2, requestId: REQUEST_ID, command: "sh -c 'echo unsafe'", files: [{ name: "test.js", content: "" }] })
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.passed, false);
  assert.match(body.stderr, /Invalid protocol, request ID or command/);
  assert.equal(body.isolation, "unverified");
  assert.match(body.attestation, /^[a-f0-9]{64}$/);
  const signedPayload = {
    protocolVersion: 2, requestId: body.requestId,
    passed: body.passed,
    exitCode: body.exitCode,
    stdout: String(body.stdout ?? "").replace(/\u0000/g, "").trim().slice(0, 20000),
    stderr: String(body.stderr ?? "").replace(/\u0000/g, "").trim().slice(0, 20000),
    durationMs: Number.isFinite(Number(body.durationMs)) ? Math.max(0, Number(body.durationMs)) : null,
    timedOut: body.timedOut === true,
    isolation: body.isolation === "microvm" || body.isolation === "hardened_container" ? body.isolation : "unverified",
    runnerId: String(body.runnerId ?? "").replace(/\u0000/g, "").trim().slice(0, 200) || null
  };
  const expected = crypto.createHmac("sha256", ATTESTATION_SECRET).update(JSON.stringify(signedPayload)).digest("hex");
  assert.equal(body.attestation, expected);
});

test("execution endpoint rejects unknown request and file fields", async () => {
  const send = payload => fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify(payload)
  });
  const extraRequest = await send({
    protocolVersion: 2, requestId: REQUEST_ID, command: "node --test",
    unexpected: "must be rejected", files: [{ name: "test.js", content: "" }]
  });
  assert.equal(extraRequest.status, 400);
  assert.match((await extraRequest.json()).stderr, /Unknown or invalid request fields/);
  const extraFile = await send({
    protocolVersion: 2, requestId: REQUEST_ID, command: "node --test",
    files: [{ name: "test.js", content: "", env: { SECRET: "not-allowed" } }]
  });
  assert.equal(extraFile.status, 400);
  assert.match((await extraFile.json()).stderr, /Unknown or invalid file fields/);
});

test("execution endpoint rejects path traversal and non-string file contents", async () => {
  const send = payload => fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify(payload)
  });
  const traversal = await send({
    protocolVersion: 2, requestId: REQUEST_ID, command: "node --test",
    files: [{ name: "../escape.js", content: "x" }]
  });
  assert.equal(traversal.status, 400);
  assert.match((await traversal.json()).stderr, /Unsafe or duplicate filename/);

  const wrongType = await send({
    protocolVersion: 2, requestId: REQUEST_ID, command: "node --test",
    files: [{ name: "test.js", content: { unexpected: true } }]
  });
  assert.equal(wrongType.status, 400);
  assert.match((await wrongType.json()).stderr, /File content must be a string/);
});

test("execution endpoint accepts safe nested project files", async () => {
  const response = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({
      protocolVersion: 2, requestId: crypto.randomUUID(), command: "node --test",
      files: [
        { name: "backend/core/engine.js", content: "module.exports = 1;" },
        { name: "backend/core/engine.test.js", content: "const engine = require('./engine');" }
      ]
    })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.passed, true);
  assert.equal(body.isolation, "hardened_container");
  assert.match(body.attestation, /^[a-f0-9]{64}$/);
});

test("successful container execution upgrades readiness from control-plane-only to verified", async () => {
  const response = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({
      protocolVersion: 2, requestId: crypto.randomUUID(), command: "node --test",
      files: [{ name: "test.js", content: "" }]
    })
  });
  assert.equal(response.status, 200);
  const health = await fetch(baseUrl + "/health");
  const status = await health.json();
  assert.equal(status.controlPlaneReady, true);
  assert.equal(status.executionVerified, true);
  assert.equal(status.ready, true);
});

test("execution endpoint rejects nested hidden or sensitive paths", async () => {
  for (const name of ["backend/.env", "backend/node_modules/pkg.js", "backend/.git/config", "backend/../escape.js"]) {
    const response = await fetch(baseUrl + "/v1/execute", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
      body: JSON.stringify({ protocolVersion: 2, requestId: REQUEST_ID, command: "node --test", files: [{ name, content: "x" }] })
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).stderr, /Unsafe or duplicate filename/);
  }
});

test("execution endpoint rejects duplicate filenames", async () => {
  const response = await fetch(baseUrl + "/v1/execute", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
    body: JSON.stringify({
      protocolVersion: 2, requestId: REQUEST_ID, command: "node --test",
      files: [{ name: "same.js", content: "one" }, { name: "same.js", content: "two" }]
    })
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).stderr, /Unsafe or duplicate filename/);
});


test("health endpoint refuses readiness when Docker image is unavailable", async () => {
  const port = await unusedPort();
  const failingDockerDir = await fs.mkdtemp(path.join(os.tmpdir(), "irhcf-no-image-"));
  const dockerPath = path.join(failingDockerDir, "docker");
  await fs.writeFile(dockerPath, "#!/bin/sh\nif [ \"$1\" = \"info\" ]; then echo test-engine; else exit 1; fi\n", { mode: 0o755 });
  await fs.chmod(dockerPath, 0o755);
  const probe = spawn(process.execPath, [path.join(__dirname, "server.js")], {
    env: { ...process.env, PORT: String(port), IRHCF_SANDBOX_RUNNER_TOKEN: TOKEN,
      IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: ATTESTATION_SECRET,
      IRHCF_SANDBOX_EXECUTION_ENABLED: "true", IRHCF_SANDBOX_ZERO_COST_CONFIRMED: "true", IRHCF_SANDBOX_IMAGE: "missing-image:test",
      PATH: failingDockerDir + path.delimiter + (process.env.PATH || ""), NODE_ENV: "test" },
    stdio: ["ignore", "ignore", "ignore"]
  });
  try {
    let response;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { response = await fetch(`http://127.0.0.1:${port}/health`); if (response) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(response);
    const body = await response.json();
    assert.equal(body.ready, false);
    assert.equal(body.controlPlaneReady, false);
    assert.equal(body.executionVerified, false);
    assert.equal(body.executionEnabled, true);
    assert.match(body.reason, /sandbox image is unavailable/);
  } finally {
    probe.kill("SIGTERM");
    await fs.rm(failingDockerDir, { recursive: true, force: true });
  }
});
