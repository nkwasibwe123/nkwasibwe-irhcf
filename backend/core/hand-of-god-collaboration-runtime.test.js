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


function pairedRuntime({ assigned = false } = {}) {
  const agents = new Map([["worker-a", { departmentId: "software_systems", state: assigned ? "assigned" : "available" }]]);
  const assignments = new Map();
  const workforce = {
    getAgent: (agentId) => agents.get(agentId) || null,
    getAssignment: (taskId) => assignments.get(taskId) || null,
    assignTask: ({ taskId, agentId, departmentId, capabilities }) => {
      if (assignments.has(taskId)) throw new Error("Task already assigned");
      const agent = agents.get(agentId);
      if (!agent || agent.departmentId !== departmentId || !capabilities.every((capability) => ["software", "debugging"].includes(capability))) {
        throw new Error("Invalid workforce assignment");
      }
      assignments.set(taskId, { taskId, agentId, departmentId, capabilities: [...capabilities] });
      agent.state = "assigned";
    },
    releaseTask: (taskId) => {
      const assignment = assignments.get(taskId);
      if (!assignment) return false;
      assignments.delete(taskId);
      agents.get(assignment.agentId).state = "available";
      return true;
    }
  };
  let tick = 0;
  return {
    workforce,
    runtime: createCollaborationRuntime({ workforce, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString() })
  };
}

test("exports and restores collaboration tasks, assignments, dependencies and audit history", () => {
  const source = pairedRuntime();
  source.runtime.createTask({ taskId: "base", title: "Base", description: "First task", departmentId: "software_systems", createdBy: "owner" });
  source.runtime.createTask({ taskId: "next", title: "Next", description: "Dependent task", departmentId: "software_systems", createdBy: "owner", dependencies: ["base"] });
  source.runtime.assign("base", "worker-a", "owner");
  source.runtime.transition("base", "active", "owner", { approved: true });
  const dto = source.runtime.exportState();
  assert.equal(dto.schemaVersion, 1);
  assert.equal(dto.aggregateType, "collaboration_runtime");

  const target = pairedRuntime({ assigned: true });
  target.workforce.assignTask({ taskId: "base", agentId: "worker-a", departmentId: "software_systems", capabilities: ["software"] });
  assert.deepEqual(target.runtime.restoreState(dto), { taskCount: 2, auditCount: 4 });
  assert.equal(target.runtime.getTask("base").state, "active");
  assert.equal(target.runtime.getTask("base").assigneeId, "worker-a");
  assert.equal(target.runtime.getAuditLog().length, 4);
  assert.throws(() => target.runtime.assign("base", "worker-a", "owner"), /Pause or return task/);
});

test("restores completed tasks without recreating released workforce assignments", () => {
  const source = pairedRuntime();
  source.runtime.createTask({ taskId: "done", title: "Done", description: "Completed task", departmentId: "software_systems", createdBy: "owner" });
  source.runtime.assign("done", "worker-a", "owner");
  source.runtime.transition("done", "active", "owner", { approved: true });
  source.runtime.transition("done", "review", "worker-a");
  source.runtime.transition("done", "completed", "reviewer", { verified: true, verifierId: "independent-reviewer", evidenceRef: "evidence://done" });
  const target = pairedRuntime();
  assert.equal(target.runtime.restoreState(source.runtime.exportState()).taskCount, 1);
  assert.equal(target.runtime.getTask("done").state, "completed");
  assert.equal(target.workforce.getAssignment("done"), null);
});

test("rejects malformed collaboration snapshots without partial restore", () => {
  const source = pairedRuntime();
  source.runtime.createTask({ taskId: "a", title: "A", description: "A", departmentId: "software_systems", createdBy: "owner" });
  source.runtime.createTask({ taskId: "b", title: "B", description: "B", departmentId: "software_systems", createdBy: "owner", dependencies: ["a"] });
  const valid = source.runtime.exportState();
  const cycle = structuredClone(valid);
  cycle.runtime.tasks[0].dependencies = ["b"];
  const target = pairedRuntime();
  assert.throws(() => target.runtime.restoreState(cycle), /cycle/);
  assert.equal(target.runtime.listTasks().length, 0);
  const wrongVersion = structuredClone(valid);
  wrongVersion.schemaVersion = 9;
  assert.throws(() => pairedRuntime().runtime.restoreState(wrongVersion), /Unsupported/);
});

test("requires exact workforce assignment match before restoring assigned tasks", () => {
  const source = pairedRuntime();
  source.runtime.createTask({ taskId: "assigned", title: "Assigned", description: "Assigned", departmentId: "software_systems", createdBy: "owner" });
  source.runtime.assign("assigned", "worker-a", "owner");
  const target = pairedRuntime();
  assert.throws(() => target.runtime.restoreState(source.runtime.exportState()), /does not match workforce registry/);
  assert.equal(target.runtime.listTasks().length, 0);
});


test("rejects forged completed state without independent verification in audit history", () => {
  const source = pairedRuntime();
  source.runtime.createTask({ taskId: "forged", title: "Forged", description: "Forged completion", departmentId: "software_systems", createdBy: "owner" });
  const snapshot = structuredClone(source.runtime.exportState());
  snapshot.runtime.tasks[0].state = "completed";
  snapshot.runtime.tasks[0].assigneeId = "worker-a";
  const target = pairedRuntime();
  assert.throws(() => target.runtime.restoreState(snapshot), /state does not match its audit history|independent verification/);
  assert.equal(target.runtime.listTasks().length, 0);
});

test("rejects completed task when its verification evidence is removed from audit", () => {
  const source = pairedRuntime();
  source.runtime.createTask({ taskId: "verified", title: "Verified", description: "Completed with evidence", departmentId: "software_systems", createdBy: "owner" });
  source.runtime.assign("verified", "worker-a", "owner");
  source.runtime.transition("verified", "active", "owner", { approved: true });
  source.runtime.transition("verified", "review", "worker-a");
  source.runtime.transition("verified", "completed", "reviewer", { verified: true, verifierId: "independent-reviewer", evidenceRef: "evidence://verified" });
  const snapshot = structuredClone(source.runtime.exportState());
  snapshot.runtime.audit.at(-1).details.evidenceRef = null;
  assert.throws(() => pairedRuntime().runtime.restoreState(snapshot), /independent verification evidence/);
});
