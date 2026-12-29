"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizePlan, createAgentOrchestrationFacade } = require("./agent-orchestration-facade");

function fixture(overrides = {}) {
  const calls = { created: [], audits: [], plans: [] };
  const taskEngine = {
    async createTask(input) { calls.created.push(input); return { id: 91, user_id: input.userId, task: input.task }; },
    async getTask(id) { return id === 91 ? { id, user_id: 7, status: "PLANNED" } : null; }
  };
  const facade = createAgentOrchestrationFacade({
    taskEngine,
    planner: async input => { calls.plans.push(input); return { summary: "Research then verify", steps: [
      { agent: "research", action: "research", goal: "Gather source-backed evidence" },
      { agent: "reviewer", action: "verify", goal: "Check evidence and completeness" }
    ] }; },
    policy: async () => ({ allowed: true }),
    audit: async event => calls.audits.push(event),
    ...overrides
  });
  return { facade, calls };
}

test("normalizes bounded multi-agent plans and identifies sensitive actions", () => {
  const plan = normalizePlan({ steps: [
    { agent: "developer", action: "deploy_production", goal: "Deploy release" }
  ] });
  assert.equal(plan.approvalRequired, true);
  assert.deepEqual(plan.sensitiveActions, ["deploy_production"]);
});

test("submits a multi-agent plan through the durable TaskEngine with audit evidence", async () => {
  const { facade, calls } = fixture();
  const result = await facade.submit({ userId: 7, task: "Build and verify a secure feature" });
  assert.equal(result.accepted, true);
  assert.equal(result.plan.steps.length, 2);
  assert.equal(calls.created.length, 1);
  assert.equal(calls.created[0].metadata.orchestration.steps.length, 2);
  assert.equal(calls.audits[0].event, "agent_task_submitted");
});

test("denies policy-rejected tasks before planning or persistence", async () => {
  const { facade, calls } = fixture({ policy: async () => ({ allowed: false, reason: "blocked" }) });
  await assert.rejects(facade.submit({ userId: 7, task: "Do work" }), { code: "ORCHESTRATION_POLICY_DENIED" });
  assert.equal(calls.plans.length, 0);
  assert.equal(calls.created.length, 0);
  assert.equal(calls.audits[0].event, "agent_task_rejected");
});

test("requires separate approval for production, owner, billing and security changes", async () => {
  for (const action of ["deploy_production", "change_owner", "change_billing", "modify_security_policy"]) {
    const { facade, calls } = fixture({ planner: async () => ({
      steps: [{ agent: "executive", action, goal: "Perform protected operation" }]
    }) });
    await assert.rejects(facade.submit({ userId: 7, task: "Protected task" }), { code: "ORCHESTRATION_APPROVAL_REQUIRED" });
    assert.equal(calls.created.length, 0);
  }
});

test("task reads are isolated to the authenticated task owner", async () => {
  const { facade } = fixture();
  assert.equal((await facade.getTask({ userId: 7, taskId: 91 })).status, "PLANNED");
  assert.equal(await facade.getTask({ userId: 8, taskId: 91 }), null);
});

test("rejects malformed plans and oversized metadata", async () => {
  assert.throws(() => normalizePlan({ steps: [] }), /between 1 and/);
  const { facade } = fixture({ limits: { metadataBytes: 16 } });
  await assert.rejects(facade.submit({ userId: 7, task: "Do work", metadata: { too: "large metadata object" } }), /size limit/);
});

test("requires a verified user identity before creating a task", async () => {
  const { facade, calls } = fixture();
  await assert.rejects(facade.submit({ task: "Do work" }), /Verified authenticated user/);
  assert.equal(calls.created.length, 0);
});
