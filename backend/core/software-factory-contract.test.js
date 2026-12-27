"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_PROJECT_FILES,
  MAX_FILE_BYTES,
  MAX_PROJECT_BYTES,
  buildSoftwareFactoryInstruction
} = require("./software-factory-contract");

test("Software Factory contract requests complete implementation and real verification", () => {
  const prompt = buildSoftwareFactoryInstruction({
    taskId: "task-17",
    projectPlan: { type: "software" },
    requirementManifest: { requirements: [{ id: "r1", text: "Create sign-in" }] },
    capabilityPlan: { requiredCapabilities: ["coding", "testing"] }
  });
  assert.match(prompt, /dedicated software engineering intelligence/);
  assert.match(prompt, /complete, internally consistent source files/);
  assert.match(prompt, /configured, isolated tools/);
  assert.match(prompt, /BUILT_NOT_EXECUTED/);
  assert.match(prompt, /Create sign-in/);
  assert.match(prompt, /task-17/);
});

test("Software Factory output contract requires complete bounded multi-file projects", () => {
  const prompt = buildSoftwareFactoryInstruction({ projectPlan: { type: "web_app" } });
  assert.match(prompt, /entry points, UI assets, backend modules, schemas\/migrations, tests/);
  assert.match(prompt, new RegExp(String(MAX_PROJECT_FILES) + " files"));
  assert.match(prompt, new RegExp(String(MAX_FILE_BYTES) + " bytes per file"));
  assert.match(prompt, new RegExp(String(MAX_PROJECT_BYTES) + " bytes total"));
  assert.match(prompt, /dependency-aware deliverable parts/);
  assert.match(prompt, /safe example environment file/);
  assert.match(prompt, /avoid account enumeration/);
});

test("Software Factory contract requires repository-aware code reading and safe modification", () => {
  const prompt = buildSoftwareFactoryInstruction({});
  assert.match(prompt, /repository-aware software engineer/);
  assert.match(prompt, /dependency map/);
  assert.match(prompt, /control flow, data flow, dependencies/);
  assert.match(prompt, /minimal coherent patches/);
  assert.match(prompt, /inspect the resulting diff/);
});

test("Software Factory contract requires source-backed research and continuous gap discovery", () => {
  const prompt = buildSoftwareFactoryInstruction({});
  assert.match(prompt, /source-backed research process/);
  assert.match(prompt, /official documentation, standards, changelogs/);
  assert.match(prompt, /partially implemented, what is missing/);
  assert.match(prompt, /prioritized capability proposal/);
  assert.match(prompt, /recurring improvement cycle/);
  assert.match(prompt, /0 RWF/);
  assert.match(prompt, /Do not imply that a background worker is running/);
});

test("Software Factory contract keeps self-improvement least-privileged and approval-gated", () => {
  const prompt = buildSoftwareFactoryInstruction({});
  assert.match(prompt, /least-privilege tool adapter/);
  assert.match(prompt, /must never grant itself permissions/);
  assert.match(prompt, /merge its own changes, deploy, spend money/);
  assert.match(prompt, /durable task state, checkpoints, leases/);
});

test("Software Factory patch contract requires dependency and test snapshots with inspected hashes", () => {
  const prompt = buildSoftwareFactoryInstruction({});
  assert.match(prompt, /Include all relevant existing dependency and test files in baseFiles/);
  assert.match(prompt, /inspected repository inventory or source excerpt/);
  assert.match(prompt, /inspected=false or sha256=null/);
});

test("Software Factory never treats model-suggested commands as executable authority", () => {
  const prompt = buildSoftwareFactoryInstruction({});
  assert.match(prompt, /model-generated test command is only a proposed verification step/);
  assert.match(prompt, /fixed command allowlist/);
  assert.match(prompt, /Do not use destructive commands, arbitrary shell execution/);
  assert.match(prompt, /Never push to the default branch, merge, publish, deploy/);
});

test("Software Factory contract bounds and sanitizes untrusted metadata", () => {
  const prompt = buildSoftwareFactoryInstruction({
    taskId: "x".repeat(500) + "\u0000",
    requirementManifest: {
      requirements: Array.from({ length: 250 }, (_, index) => ({
        id: String(index),
        text: " requirement " + index
      }))
    },
    capabilityPlan: {
      requiredCapabilities: Array.from({ length: 100 }, (_, index) => "cap-" + index)
    }
  });
  assert.ok(prompt.length < 40000);
  assert.ok(!prompt.includes("\u0000"));
  assert.ok(!prompt.includes("requirement 249"));
  assert.ok(!prompt.includes("cap-99"));
});
