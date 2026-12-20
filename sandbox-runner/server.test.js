"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { checkDockerRuntime, validate, safeEqual } = require("./server");

test("sandbox is not ready without its bearer token", async () => {
  let calls = 0;
  const result = await checkDockerRuntime({
    token: "",
    runCommand: async () => { calls += 1; return { ok: true, output: "ok" }; }
  });
  assert.deepEqual(result, { ready: false, reason: "runner_token_not_configured" });
  assert.equal(calls, 0);
});

test("sandbox is not ready when the host process is root", async () => {
  const result = await checkDockerRuntime({
    token: "test-token",
    hostUid: 0,
    runCommand: async () => { throw new Error("Docker must not be probed for a root host process"); }
  });
  assert.deepEqual(result, { ready: false, reason: "runner_host_user_must_be_unprivileged" });
});

test("sandbox is not ready when Docker daemon is unavailable", async () => {
  const calls = [];
  const result = await checkDockerRuntime({
    token: "test-token",
    runCommand: async (...args) => { calls.push(args); return { ok: false, output: "" }; }
  });
  assert.equal(result.ready, false);
  assert.equal(result.reason, "docker_daemon_unavailable");
  assert.equal(calls.length, 1);
});

test("sandbox is not ready when its execution image is missing", async () => {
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

test("sandbox is ready only when token, daemon and execution image are available", async () => {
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

test("sandbox rejects unsafe image references and malformed execution requests", async () => {
  const unsafe = await checkDockerRuntime({
    token: "test-token",
    image: "../../host",
    runCommand: async () => { throw new Error("must not execute"); }
  });
  assert.equal(unsafe.reason, "runner_image_invalid");
  assert.throws(() => validate({
    protocolVersion: 1,
    command: "sh -c id",
    files: [{ name: "x.js", content: "x" }]
  }), /Invalid protocol or command/);
  assert.throws(() => validate({
    protocolVersion: 1,
    command: "node --test",
    files: [{ name: "x.js", content: { unexpected: true } }]
  }), /File content must be a string/);
  assert.equal(safeEqual("same", "same"), true);
  assert.equal(safeEqual("same", "different"), false);
});
