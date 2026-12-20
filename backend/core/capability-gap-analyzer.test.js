"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzeCapabilityGaps, scoreGap, keyOf } = require("./capability-gap-analyzer");

test("normalizes catalog keys consistently", () => {
  assert.equal(keyOf("Voice Chat & Transcription"), "voice_chat_transcription");
});

test("detects absent capabilities and ranks high-value gaps", () => {
  const result = analyzeCapabilityGaps({
    desired: [
      { key: "basic_notes", userValue: 1, frequency: 1, severity: 1, confidence: 1, effort: 5 },
      { key: "live_voice", userValue: 5, frequency: 5, severity: 5, confidence: 1, effort: 1 }
    ]
  });
  assert.equal(result[0].key, "live_voice");
  assert.equal(result[0].gapType, "MISSING_CAPABILITY");
  assert.equal(result[0].nextAction, "research_and_specify");
});

test("does not treat registered code as operationally verified", () => {
  const [gap] = analyzeCapabilityGaps({
    desired: [{ key: "transcription", acceptanceCriteria: [{ id: "rw_kyn", description: "Kinyarwanda test" }] }],
    registry: [{ name: "transcription", enabled: true, version: "1.0.0" }]
  });
  assert.equal(gap.coverage, "present");
  assert.equal(gap.operationalStatus, "unverified");
  assert.deepEqual(gap.qualityGaps, ["rw_kyn"]);
  assert.equal(gap.gapType, "UNVERIFIED_CAPABILITY");
});

test("reports degraded health and missing dependencies", () => {
  const [gap] = analyzeCapabilityGaps({
    desired: [{ key: "image_gen", dependencies: [{ name: "image_provider" }] }],
    registry: [{ name: "image_gen", enabled: true }],
    runtimeEvidence: [{ key: "image_gen", verified: true, healthy: false, dependencies: [] }]
  });
  assert.equal(gap.operationalStatus, "degraded");
  assert.deepEqual(gap.dependencyGaps, ["image_provider"]);
  assert.equal(gap.nextAction, "reproduce_and_repair");
});

test("verified capability with all acceptance checks has no gap", () => {
  const [gap] = analyzeCapabilityGaps({
    desired: [{ key: "files", acceptanceCriteria: [{ id: "upload" }] }],
    registry: [{ name: "files", enabled: true }],
    runtimeEvidence: [{ key: "files", verified: true, healthy: true, criteria: [{ id: "upload", passed: true }] }]
  });
  assert.equal(gap.gapType, "NO_GAP");
  assert.equal(gap.operationalStatus, "verified");
});

test("priority score is bounded and deterministic", () => {
  assert.equal(scoreGap({ userValue: 5, frequency: 5, severity: 5, confidence: 1, effort: 1 }), 125);
  assert.equal(scoreGap({ userValue: 0, frequency: 0, severity: 0, confidence: 0, effort: 0 }), 0);
});
