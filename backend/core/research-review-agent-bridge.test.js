"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildResearchReviewJobs,
  dispatchResearchReviewJobs
} = require("./research-review-agent-bridge");

function sampleQueue() {
  return {
    schema_version: 1,
    tasks: [{
      task_id: "a".repeat(64),
      source_url: "https://github.com/example/project/releases/tag/v1",
      source_title: "Agent runtime release",
      source_summary: "A release note.",
      topics: ["agent-orchestration"],
      assigned_review_roles: ["agent-architecture-review", "independent-security-review"]
    }]
  };
}

test("builds bounded specialist review jobs without granting execution", () => {
  const plan = buildResearchReviewJobs(sampleQueue());
  assert.equal(plan.mode, "dry_run");
  assert.equal(plan.dispatched, false);
  assert.equal(plan.jobCount, 2);
  assert.ok(plan.jobs.every((job) =>
    job.taskKind === "research_signal_review" &&
    job.executionAuthorized === false &&
    job.implementationAuthorized === false &&
    job.productionChangeAllowed === false
  ));
});

test("deduplicates repeated source task IDs", () => {
  const queue = sampleQueue();
  queue.tasks.push({ ...queue.tasks[0] });
  const plan = buildResearchReviewJobs(queue);
  assert.equal(plan.sourceTaskCount, 1);
  assert.equal(plan.jobCount, 2);
});

test("rejects unknown roles and non-HTTPS sources", () => {
  const queue = sampleQueue();
  queue.tasks[0].assigned_review_roles = ["production-deployer"];
  assert.throws(() => buildResearchReviewJobs(queue), /unrecognized review role/);
  queue.tasks[0].assigned_review_roles = ["agent-architecture-review"];
  queue.tasks[0].source_url = "http://example.com";
  assert.throws(() => buildResearchReviewJobs(queue), /Invalid research review task/);
});

test("does not dispatch unless every explicit trust gate is enabled", async () => {
  let calls = 0;
  const dispatcher = async () => { calls += 1; return { accepted: true }; };
  const blocked = await dispatchResearchReviewJobs(sampleQueue(), {
    dispatchEnabled: true, trustedWorker: false, dispatchReviewJob: dispatcher
  });
  assert.equal(blocked.dispatched, false);
  assert.equal(calls, 0);
  const allowed = await dispatchResearchReviewJobs(sampleQueue(), {
    dispatchEnabled: true, trustedWorker: true, dispatchReviewJob: dispatcher
  });
  assert.equal(allowed.dispatched, true);
  assert.equal(calls, 2);
});
