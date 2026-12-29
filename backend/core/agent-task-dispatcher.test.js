"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorkforceRegistry } = require("./hand-of-god-agent-workforce");
const { createAgentTaskDispatcher, normalizeSteps } = require("./agent-task-dispatcher");

function fixture(overrides = {}) {
  const workforce = createWorkforceRegistry();
  workforce.registerAgent({ agentId: "research-1", roleId: "research_analyst" });
  workforce.registerAgent({ agentId: "engineer-1", roleId: "implementation_engineer" });
  const calls = { created: [], audits: [] };
  const taskEngine = { async createTask(input) { calls.created.push(input); return { id: 81, user_id: input.userId }; } };
  const dispatcher = createAgentTaskDispatcher({
    workforce,
    taskEngine,
    policy: async () => ({ allowed: true }),
    audit: async event => calls.audits.push(event),
    ...overrides
  });
  return { workforce, calls, dispatcher };
}

const steps = [
  { agentId: "research-1", capabilities: ["research"], goal: "Collect evidence" },
  { agentId: "engineer-1", capabilities: ["software"], goal: "Implement the approved design" }
];

test("validates the whole team before creating one durable task", async () => {
  const { dispatcher, calls } = fixture();
  const result = await dispatcher.dispatch({ userId: 4, task: "Build a secure service", steps });
  assert.equal(result.task.id, 81);
  assert.equal(result.plan.length, 2);
  assert.equal(result.executionEnabled, false);
  assert.equal(calls.created.length, 1);
  assert.equal(calls.created[0].metadata.specialistDispatch.steps.length, 2);
  assert.equal(calls.audits[0].event, "specialist_dispatch_persisted");
});

test("rejects a missing or over-capacity agent before persistence", async () => {
  const { dispatcher, calls } = fixture();
  await assert.rejects(dispatcher.dispatch({
    userId: 4, task: "Build", steps: [{ agentId: "unknown", capabilities: ["research"], goal: "Research" }]
  }), /missing, unavailable, or at capacity/);
  assert.equal(calls.created.length, 0);
});

test("rejects capability mismatch before persistence", async () => {
  const { dispatcher, calls } = fixture();
  await assert.rejects(dispatcher.dispatch({
    userId: 4, task: "Build", steps: [{ agentId: "research-1", capabilities: ["software"], goal: "Code" }]
  }), { code: "AGENT_CAPABILITY_MISMATCH" });
  assert.equal(calls.created.length, 0);
});

test("policy denial is audited and never creates a task", async () => {
  const { calls, dispatcher } = fixture({ policy: async () => ({ allowed: false, reason: "restricted" }) });
  await assert.rejects(dispatcher.dispatch({ userId: 4, task: "Build", steps }), { code: "AGENT_DISPATCH_POLICY_DENIED" });
  assert.equal(calls.created.length, 0);
  assert.equal(calls.audits[0].event, "specialist_dispatch_rejected");
});

test("rejects duplicate specialists, malformed goals and missing identity", async () => {
  const { workforce, dispatcher, calls } = fixture();
  assert.throws(() => normalizeSteps([steps[0], steps[0]], workforce), /only once/);
  await assert.rejects(dispatcher.dispatch({ task: "Build", steps }), /Verified authenticated user/);
  assert.equal(calls.created.length, 0);
});

test("bounds dispatch size and metadata", async () => {
  const { dispatcher, calls } = fixture({ limits: { maxMetadataBytes: 10 } });
  await assert.rejects(dispatcher.dispatch({ userId: 4, task: "Build", steps, metadata: { extra: "large" } }), /configured limit/);
  assert.equal(calls.created.length, 0);
});
