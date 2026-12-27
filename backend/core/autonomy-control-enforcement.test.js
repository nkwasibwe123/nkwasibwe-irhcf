"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { authorizeCandidateBuild, authorizeSoftwareProjectTask, revalidateCandidateBuildControl, authorizeProposalBuild } = require("./autonomy-control-enforcement");

const base = {
  actorId: 42,
  capability: "safe_feature",
  confirmed: true,
  adapterAvailable: true,
  zeroCostMode: true,
  now: 1800000000000
};

test("allows only a confirmed, zero-cost candidate build in the authenticated owner's workspace", () => {
  const result = authorizeCandidateBuild(base);
  assert.equal(result.allowed, true);
  assert.equal(result.action, "build_candidate");
  assert.equal(result.actorId, "42");
  assert.equal(result.resource, "workspace:42/capability:safe_feature");
  assert.deepEqual(result.scopes, ["candidate:build"]);
  assert.equal(result.costRwf, 0);
  assert.equal(result.policy.zeroCostDefault, true);
});

test("requires explicit confirmation before creating a candidate", () => {
  const result = authorizeCandidateBuild({ ...base, confirmed: false });
  assert.equal(result.allowed, false);
  assert.equal(result.code, "EXPLICIT_CONFIRMATION_REQUIRED");
});

test("rejects missing or invalid authenticated owner and capability context", () => {
  assert.equal(authorizeCandidateBuild({ ...base, actorId: null }).code, "REQUEST_CONTEXT_REQUIRED");
  assert.equal(authorizeCandidateBuild({ ...base, actorId: "0" }).code, "REQUEST_CONTEXT_REQUIRED");
  assert.equal(authorizeCandidateBuild({ ...base, capability: "../other" }).code, "REQUEST_CONTEXT_REQUIRED");
});

test("fails closed when adapters are unavailable or emergency stop is active", () => {
  assert.equal(authorizeCandidateBuild({ ...base, adapterAvailable: false }).code, "ADAPTER_UNAVAILABLE");
  assert.equal(authorizeCandidateBuild({ ...base, emergencyStop: true }).code, "EMERGENCY_STOP_ACTIVE");
});

test("keeps candidate build free even when zero-cost mode is disabled", () => {
  const result = authorizeCandidateBuild({ ...base, zeroCostMode: false });
  assert.equal(result.allowed, true);
  assert.equal(result.costRwf, 0);
  assert.equal(result.policy.zeroCostDefault, false);
});


test("software project task intake is gated while non-software task types are unchanged", () => {
  const allowed = authorizeSoftwareProjectTask({
    actorId: 42,
    task: "Build a website for my school with HTML, CSS and JavaScript.",
    adapterAvailable: true,
    zeroCostMode: true,
    now: 1800000000000
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.projectType, "website");
  assert.equal(allowed.action, "build_candidate");

  const storefront = authorizeSoftwareProjectTask({
    actorId: 42,
    task: "Build an e-commerce storefront with a shopping cart.",
    adapterAvailable: true,
    zeroCostMode: true,
    now: 1800000000000
  });
  assert.equal(storefront.allowed, true);
  assert.equal(storefront.projectType, "web_app");

  const blocked = authorizeSoftwareProjectTask({
    actorId: 42,
    task: "Build a website for my school.",
    adapterAvailable: true,
    emergencyStop: true,
    zeroCostMode: true,
    now: 1800000000000
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, "EMERGENCY_STOP_ACTIVE");

  const research = authorizeSoftwareProjectTask({
    actorId: 42,
    task: "Research the history of plant biology.",
    adapterAvailable: true
  });
  assert.equal(research.allowed, true);
  assert.equal(research.notApplicable, true);
});

 
test("queued candidate control is revalidated immediately before execution", () => {
  const created = authorizeCandidateBuild({
    actorId: 42, capability: "project_website", confirmed: true,
    adapterAvailable: true, zeroCostMode: true, now: 1800000000000
  });
  const control = {
    controlId: created.controlId,
    action: created.action,
    resource: created.resource,
    projectType: "website",
    scopes: ["candidate:build"]
  };
  const valid = revalidateCandidateBuildControl({
    actorId: 42, control, adapterAvailable: true,
    zeroCostMode: true, now: 1800000000000
  });
  assert.equal(valid.allowed, true);
  assert.equal(valid.revalidated, true);
  assert.equal(valid.controlId, created.controlId);

  const stopped = revalidateCandidateBuildControl({
    actorId: 42, control, adapterAvailable: true,
    emergencyStop: true, zeroCostMode: true, now: 1800000000000
  });
  assert.equal(stopped.allowed, false);
  assert.equal(stopped.code, "EMERGENCY_STOP_ACTIVE");
});

test("queued candidate authorization rejects altered owner, resource, action or scopes", () => {
  const created = authorizeCandidateBuild({
    actorId: 42, capability: "project_website", confirmed: true,
    adapterAvailable: true, zeroCostMode: true, now: 1800000000000
  });
  const control = {
    controlId: created.controlId, action: created.action,
    resource: created.resource, projectType: "website", scopes: ["candidate:build"]
  };
  assert.equal(revalidateCandidateBuildControl({
    actorId: 99, control, adapterAvailable: true, now: 1800000000000
  }).code, "CONTROL_RECORD_INVALID");
  assert.equal(revalidateCandidateBuildControl({
    actorId: 42, control: { ...control, action: "authorized_write" },
    adapterAvailable: true, now: 1800000000000
  }).code, "CONTROL_RECORD_INVALID");
  assert.equal(revalidateCandidateBuildControl({
    actorId: 42, control: { ...control, scopes: ["candidate:build", "production:write"] },
    adapterAvailable: true, now: 1800000000000
  }).code, "CONTROL_RECORD_INVALID");
});

test("tasks without candidate-control metadata retain legacy execution behavior", () => {
  assert.deepEqual(revalidateCandidateBuildControl({ actorId: 42, control: null }), {
    allowed: true, legacy: true
  });
});

 
test("self-improvement worker requires a current exact owner approval", () => {
  const issued = authorizeCandidateBuild({
    actorId: 7, capability: "improvement_task_reliability",
    confirmed: true, adapterAvailable: true, zeroCostMode: true,
    now: 1800000000000
  });
  const approval = {
    status: "approved",
    controlId: issued.controlId,
    action: issued.action,
    resource: issued.resource,
    ownerId: "7",
    approvedBy: "7",
    scopes: issued.scopes,
    expiresAt: issued.expiresAt
  };
  const allowed = authorizeProposalBuild({
    actorId: 7, capability: "improvement_task_reliability",
    approval, adapterAvailable: true, zeroCostMode: true,
    now: 1800000000000
  });
  assert.equal(allowed.allowed, true);

  assert.equal(authorizeProposalBuild({
    actorId: 7, capability: "improvement_task_reliability",
    approval: null, adapterAvailable: true, now: 1800000000000
  }).code, "EXACT_ACTION_APPROVAL_REQUIRED");

  assert.equal(authorizeProposalBuild({
    actorId: 8, capability: "improvement_task_reliability",
    approval, adapterAvailable: true, now: 1800000000000
  }).code, "EXACT_ACTION_APPROVAL_REQUIRED");

  assert.equal(authorizeProposalBuild({
    actorId: 7, capability: "improvement_task_reliability",
    approval: { ...approval, expiresAt: new Date(1800000000000 - 1).toISOString() },
    adapterAvailable: true, now: 1800000000000
  }).code, "EXACT_ACTION_APPROVAL_REQUIRED");
});

test("self-improvement proposal approval is stopped by emergency stop", () => {
  const issued = authorizeCandidateBuild({
    actorId: 7, capability: "improvement_task_reliability",
    confirmed: true, adapterAvailable: true, zeroCostMode: true,
    now: 1800000000000
  });
  const approval = {
    status: "approved", controlId: issued.controlId, action: issued.action,
    resource: issued.resource, ownerId: "7", approvedBy: "7",
    scopes: issued.scopes, expiresAt: issued.expiresAt
  };
  assert.equal(authorizeProposalBuild({
    actorId: 7, capability: "improvement_task_reliability",
    approval, adapterAvailable: true, emergencyStop: true,
    now: 1800000000000
  }).code, "EMERGENCY_STOP_ACTIVE");
});

 
test("database schema adds a durable JSONB column for self-improvement build approvals", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const schema = fs.readFileSync(path.join(__dirname, "..", "db", "schema.js"), "utf8");
  assert.match(schema, /ADD COLUMN IF NOT EXISTS build_approval JSONB NOT NULL DEFAULT '\{\}'::jsonb/);
});
