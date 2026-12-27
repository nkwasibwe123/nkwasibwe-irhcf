"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { authorizeCandidateBuild, authorizeSoftwareProjectTask } = require("./autonomy-control-enforcement");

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
