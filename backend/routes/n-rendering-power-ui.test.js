"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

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
  assert.doesNotMatch(gate, /env: process\.env/);
});
