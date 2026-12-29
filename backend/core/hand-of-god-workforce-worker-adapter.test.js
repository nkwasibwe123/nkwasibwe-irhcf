"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorkforceRegistry } = require("./hand-of-god-agent-workforce");
const { createWorkforceWorkerAdapter } = require("./hand-of-god-workforce-worker-adapter");

function setup(workerRole = "implementation_engineer") {
  const workforceRegistry = createWorkforceRegistry();
  workforceRegistry.registerAgent({ agentId: "worker-1", roleId: workerRole, capacity: 1 });
  let calls = 0;
  const workerAdapter = createWorkforceWorkerAdapter({
    workforceRegistry,
    workerAdapter: { async runPart(input) { calls += 1; return { output: { result: input.part.partId }, evidenceRef: "evidence://" + input.part.partId }; } }
  });
  return { workforceRegistry, workerAdapter, calls: () => calls };
}

const part = {
  partId: "compile-ui", departmentId: "software_systems",
  requiredCapabilities: ["software", "debugging"]
};

test("reserves a matching specialist during execution and releases capacity afterward", async () => {
  const workforce = createWorkforceRegistry();
  workforce.registerAgent({ agentId: "worker-1", roleId: "implementation_engineer", capacity: 1 });
  let observedAssignments = 0;
  const adapter = createWorkforceWorkerAdapter({
    workforceRegistry: workforce,
    workerAdapter: { async runPart() {
      observedAssignments = workforce.getAgent("worker-1").activeAssignments;
      return { output: { ok: true }, evidenceRef: "evidence://ok" };
    } }
  });
  const result = await adapter.runPart({ planId: "plan", part, workerId: "worker-1" });
  assert.equal(observedAssignments, 1);
  assert.deepEqual(result.output, { ok: true });
  assert.equal(workforce.getAgent("worker-1").activeAssignments, 0);
  assert.equal(workforce.getAgent("worker-1").state, "available");
});

test("rejects unregistered, cross-department and underqualified workers before execution", async () => {
  const { workforceRegistry } = setup();
  let called = false;
  const adapter = createWorkforceWorkerAdapter({
    workforceRegistry,
    workerAdapter: { async runPart() { called = true; return {}; } }
  });
  await assert.rejects(adapter.runPart({ planId: "p", part, workerId: "missing" }), /not a registered/);
  await assert.rejects(adapter.runPart({ planId: "p", part: { ...part, departmentId: "cybersecurity" }, workerId: "worker-1" }), /different department/);
  await assert.rejects(adapter.runPart({ planId: "p", part: { ...part, requiredCapabilities: ["network_admin"] }, workerId: "worker-1" }), /lacks required capabilities/);
  assert.equal(called, false);
});

test("requires declared department and capabilities and releases reservation on worker failure", async () => {
  const workforceRegistry = createWorkforceRegistry();
  workforceRegistry.registerAgent({ agentId: "worker-1", roleId: "implementation_engineer" });
  const adapter = createWorkforceWorkerAdapter({
    workforceRegistry,
    workerAdapter: { async runPart() { throw new Error("runner failed"); } }
  });
  await assert.rejects(adapter.runPart({ planId: "p", part: { partId: "x" }, workerId: "worker-1" }), /declare its required department/);
  await assert.rejects(adapter.runPart({ planId: "p", part: { ...part, requiredCapabilities: [] }, workerId: "worker-1" }), /declare required capabilities/);
  await assert.rejects(adapter.runPart({ planId: "p", part, workerId: "worker-1" }), /runner failed/);
  assert.equal(workforceRegistry.getAgent("worker-1").activeAssignments, 0);
});

test("independent adapter instances use collision-resistant assignment IDs", async () => {
  const workforce = createWorkforceRegistry();
  workforce.registerAgent({ agentId: "worker-a", roleId: "implementation_engineer", capacity: 1 });
  workforce.registerAgent({ agentId: "worker-b", roleId: "implementation_engineer", capacity: 1 });
  const makeAdapter = () => createWorkforceWorkerAdapter({
    workforceRegistry: workforce,
    workerAdapter: { async runPart(input) { return { output: input.workerId, evidenceRef: "evidence://" + input.workerId }; } }
  });
  const first = makeAdapter();
  const second = makeAdapter();
  const results = await Promise.all([
    first.runPart({ planId: "plan-a", part, workerId: "worker-a" }),
    second.runPart({ planId: "plan-b", part, workerId: "worker-b" })
  ]);
  assert.deepEqual(results.map(item => item.output).sort(), ["worker-a", "worker-b"]);
  assert.equal(workforce.getAgent("worker-a").activeAssignments, 0);
  assert.equal(workforce.getAgent("worker-b").activeAssignments, 0);
});
