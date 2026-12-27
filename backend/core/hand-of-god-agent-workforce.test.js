"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ROLE_TEMPLATES, createWorkforceRegistry, validateWorkforceCatalog
} = require("./hand-of-god-agent-workforce");

function clock() {
  let value = Date.parse("2026-12-27T10:00:00.000Z");
  return () => {
    const result = new Date(value).toISOString();
    value += 1000;
    return result;
  };
}

test("provides specialist role templates across all fourteen departments", () => {
  const result = validateWorkforceCatalog();
  assert.equal(result.departmentCount, 14);
  assert.equal(result.allDepartmentsCovered, true);
  assert.ok(result.roleTemplateCount >= 20);
  assert.equal(new Set(ROLE_TEMPLATES.map((item) => item.roleId)).size, ROLE_TEMPLATES.length);
});

test("registers an agent from a known role template without enabling execution", () => {
  const registry = createWorkforceRegistry({ now: clock() });
  const agent = registry.registerAgent({ agentId: "software-agent-1", roleId: "implementation_engineer" });
  assert.equal(agent.departmentId, "software_systems");
  assert.equal(agent.state, "available");
  assert.equal(agent.executionEnabled, false);
  assert.equal(agent.activeAssignments, 0);
});

test("rejects unknown roles, duplicate identities and cross-department role spoofing", () => {
  const registry = createWorkforceRegistry();
  assert.throws(() => registry.registerAgent({ agentId: "bad", roleId: "root_admin" }), /Unknown specialist/);
  registry.registerAgent({ agentId: "agent-1", roleId: "implementation_engineer" });
  assert.throws(() => registry.registerAgent({ agentId: "agent-1", roleId: "implementation_engineer" }), {
    code: "AGENT_ALREADY_EXISTS"
  });
  assert.throws(() => registry.registerAgent({
    agentId: "agent-2", roleId: "implementation_engineer", departmentId: "cybersecurity"
  }), /does not match/);
});

test("assigns only tasks matching the specialist capability and department", () => {
  const registry = createWorkforceRegistry({ now: clock() });
  registry.registerAgent({ agentId: "research-1", roleId: "research_analyst" });
  const assignment = registry.assignTask({
    taskId: "task-1", agentId: "research-1",
    departmentId: "intelligence_research", capabilities: ["research", "source_evaluation"]
  });
  assert.equal(assignment.state, "assigned");
  assert.equal(assignment.executionEnabled, false);
  assert.throws(() => registry.assignTask({
    taskId: "task-2", agentId: "research-1", capabilities: ["network_admin"]
  }), { code: "CAPABILITY_MISMATCH" });
  assert.throws(() => registry.assignTask({
    taskId: "task-3", agentId: "research-1", departmentId: "cybersecurity", capabilities: ["research"]
  }), /does not match/);
});

test("enforces agent capacity and duplicate task assignment", () => {
  const registry = createWorkforceRegistry();
  registry.registerAgent({ agentId: "agent-cap", roleId: "research_analyst", capacity: 1 });
  registry.assignTask({ taskId: "task-a", agentId: "agent-cap", capabilities: ["research"] });
  assert.throws(() => registry.assignTask({
    taskId: "task-b", agentId: "agent-cap", capabilities: ["research"]
  }), { code: "AGENT_CAPACITY_REACHED" });
  assert.throws(() => registry.assignTask({
    taskId: "task-a", agentId: "agent-cap", capabilities: ["research"]
  }), { code: "TASK_ALREADY_ASSIGNED" });
});

test("releases work and safely updates agent state", () => {
  const registry = createWorkforceRegistry();
  registry.registerAgent({ agentId: "agent-release", roleId: "implementation_engineer" });
  registry.assignTask({ taskId: "task-release", agentId: "agent-release", capabilities: ["software"] });
  assert.throws(() => registry.setAgentState("agent-release", "retired"), /Release active tasks/);
  assert.equal(registry.releaseTask("task-release"), true);
  assert.equal(registry.releaseTask("task-release"), false);
  assert.equal(registry.listAgents()[0].state, "available");
  assert.equal(registry.setAgentState("agent-release", "paused").state, "paused");
  assert.throws(() => registry.assignTask({
    taskId: "task-paused", agentId: "agent-release", capabilities: ["software"]
  }), /not available/);
});

test("validates agent state and capacity inputs", () => {
  const registry = createWorkforceRegistry();
  assert.throws(() => registry.registerAgent({ agentId: "agent-invalid", roleId: "research_analyst", capacity: 0 }), /capacity/);
  registry.registerAgent({ agentId: "agent-valid", roleId: "research_analyst" });
  assert.throws(() => registry.setAgentState("agent-valid", "self_evolving"), /Unknown agent state/);
});


test("exports and restores workforce agents, assignments and capacity state",()=>{
 const source=createWorkforceRegistry({now:clock()});
 source.registerAgent({agentId:"worker-a",roleId:"research_analyst",capacity:2});
 source.assignTask({taskId:"task-a",agentId:"worker-a",departmentId:"intelligence_research",capabilities:["research"]});
 source.assignTask({taskId:"task-b",agentId:"worker-a",departmentId:"intelligence_research",capabilities:["source_evaluation"]});
 source.setAgentState("worker-a","paused");
 const dto=source.exportState();
 assert.equal(dto.schemaVersion,1);
 assert.equal(dto.aggregateType,"workforce_registry");
 const restored=createWorkforceRegistry({now:clock()});
 assert.deepEqual(restored.restoreState(dto),{agentCount:1,assignmentCount:2});
 assert.equal(restored.getAgent("worker-a").activeAssignments,2);
 assert.equal(restored.getAgent("worker-a").state,"paused");
 assert.equal(restored.getAssignment("task-b").agentId,"worker-a");
 assert.throws(()=>restored.assignTask({taskId:"task-c",agentId:"worker-a",capabilities:["research"]}),/not available/);
});
test("rejects forged workforce capacity, role and assignment snapshots without partial restore",()=>{
 const source=createWorkforceRegistry();
 source.registerAgent({agentId:"worker-a",roleId:"research_analyst",capacity:2});
 source.assignTask({taskId:"task-a",agentId:"worker-a",capabilities:["research"]});
 const dto=source.exportState();
 const badCount=structuredClone(dto);
 badCount.registry.agents[0].activeAssignments=0;
 const target=createWorkforceRegistry();
 assert.throws(()=>target.restoreState(badCount),/count does not match/);
 assert.equal(target.listAgents().length,0);
 const badRole=structuredClone(dto);
 badRole.registry.agents[0].departmentId="cybersecurity";
 assert.throws(()=>createWorkforceRegistry().restoreState(badRole),/role does not match/);
 const badCapability=structuredClone(dto);
 badCapability.registry.assignments[0].capabilities=["network_admin"];
 assert.throws(()=>createWorkforceRegistry().restoreState(badCapability),/exceeds agent capabilities/);
});
test("rejects duplicate restore into a non-empty workforce registry",()=>{
 const source=createWorkforceRegistry();
 source.registerAgent({agentId:"worker-a",roleId:"research_analyst"});
 const target=createWorkforceRegistry();
 target.registerAgent({agentId:"existing",roleId:"research_analyst"});
 assert.throws(()=>target.restoreState(source.exportState()),/empty before restore/);
});
