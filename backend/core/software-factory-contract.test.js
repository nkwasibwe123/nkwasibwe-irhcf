"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildSoftwareFactoryInstruction } = require("./software-factory-contract");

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

test("Software Factory contract bounds and sanitizes untrusted metadata", () => {
  const prompt = buildSoftwareFactoryInstruction({
    taskId: "x".repeat(500) + "\u0000",
    requirementManifest: {
      requirements: Array.from({ length: 250 }, (_, index) => ({
        id: String(index), text: "  requirement " + index + "  "
      }))
    },
    capabilityPlan: { requiredCapabilities: Array.from({ length: 100 }, (_, index) => "cap-" + index) }
  });
  assert.ok(prompt.length < 40000);
  assert.ok(!prompt.includes("\u0000"));
  assert.ok(!prompt.includes("requirement 249"));
  assert.ok(!prompt.includes("cap-99"));
});
