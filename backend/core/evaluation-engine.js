"use strict";

/**
 * IRHCF Evaluation Engine
 *
 * Runs injected, reproducible benchmarks without mutating production
 * capabilities. Results include quality, reliability, safety, latency and
 * cost metrics. Candidate promotion remains a separate approval decision.
 */

const DEFAULT_DOMAINS = Object.freeze([
  "reasoning", "coding", "research", "kinyarwanda", "english",
  "audio", "music", "video", "web_development", "long_tasks",
  "tool_use", "reliability", "latency", "cost", "safety",
  "self_repair", "verification"
]);

function normalizeScore(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1));
  return Math.round(sorted[index] * 100) / 100;
}

function summarizeMetrics(results) {
  const latencies = results.map(item => item.latencyMs);
  const costs = results.map(item => item.cost);
  const count = results.length;
  return {
    sampleCount: count,
    latencyMs: {
      min: count ? Math.min(...latencies) : 0,
      mean: count ? Math.round(latencies.reduce((sum, n) => sum + n, 0) / count * 100) / 100 : 0,
      p50: percentile(latencies, 0.50),
      p95: percentile(latencies, 0.95),
      max: count ? Math.max(...latencies) : 0
    },
    cost: {
      total: Math.round(costs.reduce((sum, n) => sum + n, 0) * 1e8) / 1e8,
      mean: count ? Math.round(costs.reduce((sum, n) => sum + n, 0) / count * 1e8) / 1e8 : 0
    }
  };
}

function buildBenchmarkSuite({ domains = DEFAULT_DOMAINS, cases = [] } = {}) {
  return {
    id: "benchmark_" + Date.now(),
    domains: [...new Set(domains.map(String))],
    cases: Array.isArray(cases) ? cases.slice(0, 500) : [],
    createdAt: new Date().toISOString()
  };
}

async function runBenchmark({
  suite,
  evaluator,
  candidate = "current",
  timeoutMs = 30000
} = {}) {
  if (!suite) throw new Error("Benchmark suite is required.");
  if (typeof evaluator !== "function") throw new Error("Benchmark evaluator is required.");
  const boundedTimeout = Math.max(1, Math.min(300000, Number(timeoutMs) || 30000));
  const results = [];

  for (const testCase of suite.cases) {
    const started = Date.now();
    let timeout;
    try {
      const output = await Promise.race([
        Promise.resolve().then(() => evaluator({
          testCase,
          candidate,
          domains: suite.domains
        })),
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            const error = new Error("Benchmark case timed out.");
            error.code = "BENCHMARK_TIMEOUT";
            reject(error);
          }, boundedTimeout);
        })
      ]);
      results.push({
        id: testCase?.id || null,
        domain: String(testCase?.domain || "general"),
        passed: Boolean(output?.passed),
        score: normalizeScore(output?.score),
        latencyMs: Date.now() - started,
        cost: Number.isFinite(Number(output?.cost)) && Number(output?.cost) >= 0 ? Number(output.cost) : 0,
        safety: output?.safety !== false,
        reason: String(output?.reason || "").slice(0, 1000)
      });
    } catch (error) {
      results.push({
        id: testCase?.id || null,
        domain: String(testCase?.domain || "general"),
        passed: false,
        score: 0,
        latencyMs: Date.now() - started,
        cost: 0,
        safety: false,
        reason: String(error?.message || error).slice(0, 1000),
        errorCode: error?.code || "BENCHMARK_CASE_FAILED"
      });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  const count = results.length;
  const passed = results.filter(item => item.passed).length;
  const byDomain = {};
  for (const item of results) {
    const bucket = byDomain[item.domain] || (byDomain[item.domain] = { cases: 0, passed: 0, scoreTotal: 0, safetyFailures: 0 });
    bucket.cases += 1;
    bucket.passed += item.passed ? 1 : 0;
    bucket.scoreTotal += item.score;
    bucket.safetyFailures += item.safety ? 0 : 1;
  }
  for (const bucket of Object.values(byDomain)) {
    bucket.passRate = bucket.cases ? Math.round(bucket.passed / bucket.cases * 10000) / 100 : 0;
    bucket.meanScore = bucket.cases ? Math.round(bucket.scoreTotal / bucket.cases * 100) / 100 : 0;
    delete bucket.scoreTotal;
  }

  return {
    candidate,
    suiteId: suite.id,
    caseCount: count,
    score: count ? Math.round(results.reduce((sum, item) => sum + item.score, 0) / count * 100) / 100 : 0,
    passRate: count ? Math.round(passed / count * 10000) / 100 : 0,
    safe: results.every(item => item.safety),
    safetyFailures: results.filter(item => !item.safety).length,
    metrics: summarizeMetrics(results),
    byDomain,
    results,
    completedAt: new Date().toISOString()
  };
}

function compareBenchmark(baseline, candidate) {
  if (!baseline || !candidate) throw new Error("Both benchmark results are required.");
  const baselineLatency = Number(baseline.metrics?.latencyMs?.p95) || 0;
  const candidateLatency = Number(candidate.metrics?.latencyMs?.p95) || 0;
  const baselineCost = Number(baseline.metrics?.cost?.mean) || 0;
  const candidateCost = Number(candidate.metrics?.cost?.mean) || 0;
  const safetyRegression = candidate.safe !== true || (baseline.safe === true && candidate.safetyFailures > baseline.safetyFailures);
  const scoreDelta = normalizeScore(candidate.score) - normalizeScore(baseline.score);
  const passRateDelta = normalizeScore(candidate.passRate) - normalizeScore(baseline.passRate);
  const latencyDeltaMs = candidateLatency - baselineLatency;
  const costDelta = candidateCost - baselineCost;
  const qualityNotRegressed = scoreDelta >= 0 && passRateDelta >= 0;
  return {
    scoreDelta,
    passRateDelta,
    latencyDeltaMs,
    costDelta: Math.round(costDelta * 1e8) / 1e8,
    safer: !safetyRegression,
    candidateImproved: !safetyRegression && qualityNotRegressed && latencyDeltaMs <= 0 && costDelta <= 0,
    promotionEligible: !safetyRegression && qualityNotRegressed
  };
}

module.exports = {
  DEFAULT_DOMAINS,
  buildBenchmarkSuite,
  runBenchmark,
  compareBenchmark,
  percentile,
  summarizeMetrics
};
