"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { selectProjectChecks, executeProjectChecks } = require("./software-factory-execution");

test("selects declared npm test and build scripts", () => {
  const selected = selectProjectChecks([{ name: "package.json", content: JSON.stringify({ scripts: { test: "node --test", build: "vite build" } }) }]);
  assert.deepEqual(selected.checks.map(item => item.command), ["npm test", "npm run build"]);
});

test("uses node test runner when standalone test files exist", () => {
  const selected = selectProjectChecks([{ name: "app.test.js", content: "test('x',()=>{})" }]);
  assert.deepEqual(selected.checks, [{ kind: "test", command: "node --test" }]);
});

test("does not pretend source-only artifacts were runtime tested", async () => {
  const result = await executeProjectChecks({ files: [{ name: "index.html", content: "<!doctype html>" }] });
  assert.equal(result.status, "not_run");
  assert.match(result.reason, /not runtime tests/i);
});

test("accepts nested source and test paths", async () => {
  const result = await executeProjectChecks({
    files: [
      { name: "package.json", content: JSON.stringify({ scripts: { test: "node --test" } }) },
      { name: "src/index.js", content: "module.exports = 1;" },
      { name: "tests/index.test.js", content: "test('ok',()=>{})" }
    ],
    runCommand: async ({ command }) => ({ passed: command === "npm test", exitCode: 0 })
  });
  assert.equal(result.status, "passed");
});

test("rejects hidden, dependency and traversal path segments", async () => {
  for (const name of ["src/../escape.js", ".env", "src/.secret", "node_modules/pkg/index.js", "C:/outside.js"]) {
    const result = await executeProjectChecks({ files: [{ name, content: "x" }], runCommand: async () => ({ passed: true }) });
    assert.equal(result.status, "blocked", name);
  }
});

test("blocks unsafe files before calling the runner", async () => {
  let calls = 0;
  const result = await executeProjectChecks({
    files: [{ name: "../escape.js", content: "process.exit(1)" }],
    runCommand: async () => { calls++; return { passed: true }; }
  });
  assert.equal(result.status, "blocked");
  assert.equal(calls, 0);
});

test("blocks duplicate file names before calling the isolated runner", async () => {
  let calls = 0;
  const result = await executeProjectChecks({
    files: [
      { name: "app.test.js", content: "test('first',()=>{})" },
      { name: "app.test.js", content: "test('second',()=>{})" }
    ],
    runCommand: async () => { calls++; return { passed: true }; }
  });
  assert.equal(result.status, "blocked");
  assert.match(result.reason, /duplicate name/i);
  assert.equal(calls, 0);
});

test("runs checks in order and preserves failing evidence", async () => {
  const calls = [];
  const result = await executeProjectChecks({
    files: [{ name: "package.json", content: JSON.stringify({ scripts: { test: "node --test", build: "vite build" } }) }],
    runCommand: async input => {
      calls.push(input.command);
      return { passed: input.command === "npm test", exitCode: input.command === "npm test" ? 0 : 1, stdout: "bounded" };
    }
  });
  assert.deepEqual(calls, ["npm test", "npm run build"]);
  assert.equal(result.status, "failed");
  assert.equal(result.checks[0].status, "passed");
  assert.equal(result.checks[1].status, "failed");
});

test("records missing isolated runner as blocked, not passed", async () => {
  const result = await executeProjectChecks({
    files: [{ name: "app.test.js", content: "test('x',()=>{})" }]
  });
  assert.equal(result.status, "blocked");
});
