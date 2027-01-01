"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../../");
const html = fs.readFileSync(path.join(root, "n-rendering-power.html"), "utf8");
const js = fs.readFileSync(path.join(root, "n-rendering-power.js"), "utf8");

test("native dashboard has unique DOM IDs and every JavaScript ID reference exists", () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, "dashboard HTML must not contain duplicate IDs");
  const references = [...js.matchAll(/\$\("([^"]+)"\)/g)].map(match => match[1]);
  const missing = [...new Set(references)].filter(id => !ids.includes(id));
  assert.deepEqual(missing, [], "every JavaScript DOM lookup must have a matching HTML element");
});

test("native dashboard exposes the independent native panel and safe metadata-only actions", () => {
  assert.match(html, /data-tab="native"/);
  assert.match(html, /data-panel="native"/);
  for (const id of [
    "nativeProjectForm", "nativeEnvironmentForm", "nativeServiceForm",
    "nativeCapabilitiesList", "nativeReadinessList", "nativeWorkerDetails", "nativeReleaseQueueCount", "nativeQuotaList",
    "nativeServicesList", "nativeStatusMessage"
  ]) assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(html, /SAFETY GATE/);
  assert.match(html, /Build\/runtime execution iracyafunze/i);
  assert.match(js, /\/api\/n-rendering-power\/native/);
  assert.match(js, /Idempotency-Key/);
  assert.match(js, /Disabled by safety gate/);
});

test("native dashboard renders capability and project data using text nodes", () => {
  assert.match(js, /name\.textContent = item\.name/);
  assert.match(js, /note\.textContent = item\.note/);
  assert.match(js, /title\.textContent = project\.name/);
  assert.doesNotMatch(js, /nativeCapabilitiesList\.innerHTML/);
  assert.doesNotMatch(js, /nativeProjectsList\.innerHTML/);
});
