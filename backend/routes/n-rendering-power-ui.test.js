"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "n-rendering-power.html"), "utf8");
const client = fs.readFileSync(path.join(root, "n-rendering-power.js"), "utf8");
const stylesheet = fs.readFileSync(path.join(root, "n-rendering-power.css"), "utf8");

test("N rendering power exposes a dedicated Testing and QA tab and panel", () => {
  assert.match(html, /data-tab="testing"/);
  assert.match(html, /data-panel="testing"/);
  assert.match(html, /Testing &amp; QA|Testing & QA/);
  assert.match(html, /qualityGateCopyStatus/);
  assert.match(html, /Open automated test results/);
});

test("N rendering power QA panel documents all four test result states", () => {
  for (const state of ["PASS", "FAIL", "SKIPPED", "NOT RUN"]) {
    assert.ok(html.includes(state), "Missing test result state: " + state);
  }
});

test("QA command copy action is optional-safe and does not execute server commands", () => {
  assert.match(client, /copyQualityGateCommandButton/);
  assert.match(client, /node backend\/scripts\/ncc-quality-gate\.js/);
  assert.match(client, /navigator\.clipboard\?\.writeText/);
  assert.doesNotMatch(client, /child_process|spawnSync|execSync/);
});

test("QA dashboard stylesheet includes responsive layouts", () => {
  assert.match(stylesheet, /\.nr-quality-grid/);
  assert.match(stylesheet, /@media\(max-width:520px\)/);
});

test("quality gate syntax-checks the dashboard client and blocks remote database targets", () => {
  const gate = fs.readFileSync(path.join(root, "backend", "scripts", "ncc-quality-gate.js"), "utf8");
  assert.match(gate, /\.\.\/n-rendering-power\.js/);
  assert.match(gate, /allowedDatabaseHosts/);
  assert.match(gate, /production and remote database URLs are blocked/);
  assert.match(gate, /env: testEnv/);
  assert.ok(gate.includes("for (const file of syntaxFiles)"));
  assert.ok(gate.includes('run("JavaScript syntax: " + file, ["--check", file])'));
  assert.doesNotMatch(gate, /--check", \.\.\.syntaxFiles/);
  assert.doesNotMatch(gate, /env: process\.env/);
});

test("quality gate refuses remote PostgreSQL URLs without exposing credentials", () => {
  const gatePath = path.join(root, "backend", "scripts", "ncc-quality-gate.js");
  const result = spawnSync(process.execPath, [gatePath], {
    cwd: path.join(root, "backend"),
    env: {
      PATH: process.env.PATH || "",
      NCC_POSTGRES_URL: "postgres://private-user:private-password@db.example.com/production"
    },
    encoding: "utf8",
    timeout: 5000
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /production and remote database URLs are blocked/);
  assert.doesNotMatch(result.stderr + result.stdout, /private-user|private-password|db\.example\.com/);
});

test("GitHub Actions QA workflow uses a disposable PostgreSQL service and read-only permissions", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "backend-node-tests.yml"), "utf8");
  assert.match(workflow, /permissions:\s*contents: read/);
  assert.match(workflow, /timeout-minutes: 10/);
  assert.match(workflow, /image: postgres:16/);
  assert.match(workflow, /NCC_POSTGRES_URL: postgres:\/\/postgres:postgres@localhost:5432\/postgres/);
  assert.match(workflow, /npm ci --ignore-scripts/);
  assert.match(workflow, /node scripts\/ncc-quality-gate\.js/);
  assert.doesNotMatch(workflow, /secrets\./);
  assert.match(workflow, /if: github\.event_name == 'workflow_dispatch'/);
  assert.match(workflow, /runs-on: macos-14/);
});
