"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildBenchmarkSuite,
  runBenchmark,
  compareBenchmark,
  percentile
} = require("./evaluation-engine");

test("benchmark suite deduplicates domains and caps cases", () => {
  const suite = buildBenchmarkSuite({
    domains: ["coding", "coding", "research"],
    cases: Array.from({ length: 510 }, (_, id) => ({ id }))
  });
  assert.deepEqual(suite.domains, ["coding", "research"]);
  assert.equal(suite.cases.length, 500);
});

test("benchmark reports quality, reliability, latency, cost and domain metrics", async () => {
  const suite = {
    id: "test-suite",
    domains: ["coding", "research"],
    cases: [
      { id: "c1", domain: "coding" },
      { id: "c2", domain: "coding" },
      { id: "r1", domain: "research" }
    ]
  };
  const result = await runBenchmark({
    suite,
    evaluator: async ({ testCase }) => ({
      passed: testCase.id !== "c2",
      score: testCase.id === "c2" ? 50 : 100,
      cost: 0.02,
      safety: true
    })
  });
  assert.equal(result.caseCount, 3);
  assert.equal(result.passRate, 66.67);
  assert.equal(result.score, 83.33);
  assert.equal(result.safe, true);
  assert.equal(result.metrics.cost.total, 0.06);
  assert.equal(result.byDomain.coding.cases, 2);
  assert.equal(result.byDomain.coding.passRate, 50);
  assert.ok(result.metrics.latencyMs.p95 >= 0);
});

test("benchmark timeout is a failed and unsafe case", async () => {
  const result = await runBenchmark({
    suite: { id: "timeout", domains: ["coding"], cases: [{ id: "slow", domain: "coding" }] },
    timeoutMs: 5,
    evaluator: () => new Promise(resolve => setTimeout(() => resolve({ passed: true, score: 100 }), 40))
  });
  assert.equal(result.passRate, 0);
  assert.equal(result.safe, false);
  assert.equal(result.results[0].errorCode, "BENCHMARK_TIMEOUT");
});

test("percentile handles empty and sorted samples", () => {
  assert.equal(percentile([], 0.95), 0);
  assert.equal(percentile([10, 1, 5, 2], 0.5), 2);
  assert.equal(percentile([10, 1, 5, 2], 0.95), 10);
});

test("candidate promotion eligibility rejects safety regressions and reports latency/cost deltas", () => {
  const baseline = {
    score: 90,
    passRate: 90,
    safe: true,
    safetyFailures: 0,
    metrics: { latencyMs: { p95: 200 }, cost: { mean: 0.1 } }
  };
  const improved = {
    score: 92,
    passRate: 95,
    safe: true,
    safetyFailures: 0,
    metrics: { latencyMs: { p95: 150 }, cost: { mean: 0.08 } }
  };
  const comparison = compareBenchmark(baseline, improved);
  assert.equal(comparison.candidateImproved, true);
  assert.equal(comparison.promotionEligible, true);
  assert.equal(comparison.latencyDeltaMs, -50);
  assert.equal(comparison.costDelta, -0.02);

  const unsafe = { ...improved, safe: false, safetyFailures: 1 };
  assert.equal(compareBenchmark(baseline, unsafe).promotionEligible, false);
});
