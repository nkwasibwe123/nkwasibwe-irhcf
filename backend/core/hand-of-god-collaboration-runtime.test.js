"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createCollaborationRuntime } = require("./hand-of-god-collaboration-runtime");

function setup() {
  const agents = new Map([
    ["agent-a", { departmentId: "software_systems", state: "available" }],
    ["agent-b", { departmentId: "software_systems", state: "available" }],
    ["agent-x", { departmentId: "cybersecurity", state: "available" }]
  ]);
  const assignments = new Map();
  const workforce = {
    getAgent: (id) => agents.get(id) || null,
    assignTask: ({ taskId, agentId, departmentId, capabilities }) => {
      if (assignments.has(taskId)) throw new Error("Task already assigned");
      const agent = agents.get(agentId);
      if (!agent || agent.departmentId !== departmentId || !capabilities.every((capability) => ["software", "debugging", "api_design"].includes(capability))) {
        throw new Error("Workforce assignment rejected");
      }
      assignments.set(taskId, agentId);
      agent.state = "assigned";
    },
    releaseTask: (taskId) => {
      const agentId = assignments.get(taskId);
      if (!agentId) return false;
      assignments.delete(taskId);
      const agent = agents.get(agentId);
      if (agent && ![...assignments.values()].includes(agentId)) agent.state = "available";
      return true;
    }
  };
  let tick = 0;
  return createCollaborationRuntime({ workforce, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString() });
}

test("creates tasks and enforces dependency ordering", () => {
  const runtime = setup();
  runtime.createTask({ taskId: "design", title: "Design API", description: "Define API contract", departmentId: "software_systems", createdBy: "owner" });
  runtime.createTask({ taskId: "build", title: "Build API", description: "Implement contract", departmentId: "software_systems", createdBy: "owner", dependencies: ["design"] });
  assert.throws(() => runtime.assign("build", "agent-a", "owner"), /Dependencies are not complete/);
  assert.throws(() => runtime.createTask({ taskId: "bad", title: "Bad", description: "Cycle", departmentId: "software_systems", createdBy: "owner", dependencies: ["bad"] }), /Unknown dependency/);
  runtime.assign("design", "agent-a", "owner");
  assert.throws(() => runtime.transition("design", "active", "owner"), /approval/);
  runtime.transition("design", "active", "owner", { approved: true });
  runtime.transition("design", "review", "agent-a");
  assert.throws(() => runtime.transition("design", "completed", "reviewer", { verified: true, verifierId: "agent-a", evidenceRef: "test://same" }), /cannot independently verify/);
  runtime.transition("design", "completed", "reviewer", { verified: true, verifierId: "independent-reviewer", evidenceRef: "test://design" });
  runtime.assign("build", "agent-b", "owner");
  assert.equal(runtime.getTask("build").state, "ready");
});

test("rejects cross-department assignment and validates handoff", () => {
  const runtime = setup();
  runtime.createTask({ taskId: "t1", title: "Implement", description: "Build feature", departmentId: "software_systems", createdBy: "owner" });
  assert.throws(() => runtime.assign("t1", "agent-x", "owner"), /unavailable or belongs/);
  runtime.assign("t1", "agent-a", "owner");
  const handed = runtime.handoff("t1", "agent-b", "owner", "Capacity balancing");
  assert.equal(handed.assigneeId, "agent-b");
  assert.equal(handed.state, "ready");
});

test("records append-only audit events and forbids invalid transitions", () => {
  const runtime = setup();
  runtime.createTask({ taskId: "t2", title: "Review", description: "Review a change", departmentId: "software_systems", createdBy: "owner" });
  assert.throws(() => runtime.transition("t2", "completed", "owner", { verified: true, verifierId: "reviewer", evidenceRef: "test://e" }), /Invalid collaboration transition/);
  const log = runtime.getAuditLog();
  assert.equal(log.length, 1);
  assert.equal(log[0].type, "task_created");
  assert.equal(runtime.getAuditLog(1).length, 0);
  assert.equal(runtime.getTask("t2").executionEnabled, false);
});
