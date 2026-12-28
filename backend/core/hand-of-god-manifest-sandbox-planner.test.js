"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createManifestSandboxPlanner } = require("./hand-of-god-manifest-sandbox-planner");

const input = {
  planId: "plan-1",
  workerId: "agent-1",
  part: {
    partId: "part-1",
    instruction: "UNTRUSTED PROMPT MUST NOT REACH THE TEMPLATE RESOLVER",
    departmentId: "software_systems",
    requiredCapabilities: ["software"],
    requiredOutputs: ["testReport"]
  },
  authorization: { allowed: true, grantId: "grant-1" }
};

test("passes only structured identifiers and capabilities to trusted resolver", async () => {
  let received;
  const planner = createManifestSandboxPlanner({
    resolveTemplate: async (context) => {
      received = context;
      return { files: [{ name: "smoke.test.js", content: "require('node:assert').ok(true);" }], command: "node --test", timeoutMs: 5000 };
    }
  });
  const job = await planner(input);
  assert.equal(Object.hasOwn(received, "instruction"), false);
  assert.equal(received.taskBrief, input.part.instruction);
  assert.equal(received.title, "");
  assert.equal(job.command, "node --test");
  assert.equal(job.timeoutMs, 5000);
  assert.equal(job.files.length, 1);
  assert.equal(Object.isFrozen(job), true);
});

test("requires explicit consent before resolving a template", async () => {
  let called = false;
  const planner = createManifestSandboxPlanner({
    resolveTemplate: () => { called = true; return null; }
  });
  await assert.rejects(() => planner({ ...input, authorization: null }), /owner consent/i);
  assert.equal(called, false);
});

test("rejects shell commands outside the runner allowlist", async () => {
  const planner = createManifestSandboxPlanner({
    resolveTemplate: () => ({ files: [{ name: "x.js", content: "1" }], command: "sh -c id" })
  });
  await assert.rejects(() => planner(input), { code: "SANDBOX_COMMAND_NOT_ALLOWED" });
});

test("rejects path traversal and hidden files", async () => {
  const planner = createManifestSandboxPlanner({
    resolveTemplate: () => ({ files: [{ name: "../escape.js", content: "1" }], command: "node --test" })
  });
  await assert.rejects(() => planner(input), /Unsafe sandbox file name/);
});

test("rejects oversized files and invalid timeouts", async () => {
  const tooLarge = createManifestSandboxPlanner({
    resolveTemplate: () => ({ files: [{ name: "x.js", content: "x".repeat(500001) }], command: "node --test" })
  });
  await assert.rejects(() => tooLarge(input), /size limit/i);
  const badTimeout = createManifestSandboxPlanner({
    resolveTemplate: () => ({ files: [{ name: "x.js", content: "1" }], command: "node --test", timeoutMs: 999999 })
  });
  await assert.rejects(() => badTimeout(input), /timeout/i);
});

test("rejects unsupported manifest fields", async () => {
  const planner = createManifestSandboxPlanner({
    resolveTemplate: () => ({ files: [{ name: "x.js", content: "1" }], command: "node --test", env: { SECRET: "no" } })
  });
  await assert.rejects(() => planner(input), /unsupported field/i);
});
