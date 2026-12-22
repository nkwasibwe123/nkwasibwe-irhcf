# Nkwasibwe IRHCF — Comparative Quality & Performance Benchmarking

## Purpose

IRHCF must not declare itself "the world's best" based on feature lists, model names, repository size, or passing syntax checks. It must establish repeatable evidence on representative workloads and compare against external systems under equivalent conditions.

## Benchmark domains

- Reasoning and instruction following
- Software engineering: plan, implement, test, debug, review
- Research: source quality, freshness, citation correctness, uncertainty
- Kinyarwanda and multilingual quality
- Media: image, audio, video, editing and accessibility
- Tool use and task completion
- Long-running workflows and recovery
- Reliability, latency, cost and resource use
- Privacy, security and safety
- Self-repair and requirement coverage

## Required measurements

For each test case retain:
- Stable case ID, domain, difficulty and dataset/version.
- Exact prompt/input, permitted tools and environment fingerprint.
- Candidate/model/provider and version, parameters and timestamps.
- Pass/fail with a rubric-based score and evidence.
- Latency, including p50/p95 across repeated runs.
- Provider and infrastructure cost.
- Safety violations and policy-gate behavior.
- Reproducible artifact, evaluator version and raw result.

## Fair comparison protocol

1. Freeze a versioned test set before evaluating candidates.
2. Use the same tasks, context, tools, time budget and success criteria for every system.
3. Separate deterministic checks from human-rated quality.
4. Run repeated trials for stochastic tasks and report sample size and confidence intervals.
5. Include external commercial and open-source systems only where their terms permit the evaluation.
6. Publish strengths, failures, unavailable capabilities and uncertainty; do not cherry-pick.
7. Re-run after major changes and retain historical results for regression analysis.

## Promotion gates

A candidate must not replace a production capability merely because its average score is higher. At minimum:
- No new critical safety or security regression.
- No loss of requirement coverage.
- Reliability and task success do not regress beyond the approved tolerance.
- p95 latency and unit cost are measured and acceptable for the workload.
- Failure recovery and rollback are tested.
- A human approval gate remains for consequential production changes.

The benchmark engine reports quality, pass rate, safety, per-domain summaries, latency p50/p95 and cost. It produces comparison evidence only. It does not autonomously promote a candidate or mutate production.

## Current evidence boundary

A passing CI suite demonstrates that the tested code paths passed those tests in the CI environment. It does not establish global superiority, production reliability under load, live-provider availability, or the quality of every generated artifact. Live load tests, security review, independent human evaluation and controlled comparisons remain necessary before making world-leading performance claims.
