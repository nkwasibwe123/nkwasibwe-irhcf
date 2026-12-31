"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { checksumValid, parseTleEpoch, inspectTleRecords } = require("./n-internet-satellite-ephemeris");

function withChecksum(prefix) {
  assert.equal(prefix.length, 68);
  let sum = 0;
  for (const char of prefix) {
    if (/\d/.test(char)) sum += Number(char);
    else if (char === "-") sum += 1;
  }
  return prefix + String(sum % 10);
}

function sampleTle(epoch = "26365.50000000") {
  const line1 = withChecksum("1 25544U 98067A   " + epoch + "  .00016717  00000-0  30115-3 0  999");
  const line2 = withChecksum("2 25544  51.6416  21.1234 0005000  80.0000  40.0000 15.5000000012345");
  return { name: "ISS (ZARYA)", line1, line2 };
}

test("TLE checksum validates both lines and rejects altered data", () => {
  const tle = sampleTle();
  assert.equal(tle.line1.length, 69);
  assert.equal(tle.line2.length, 69);
  assert.equal(checksumValid(tle.line1), true);
  assert.equal(checksumValid(tle.line2), true);
  assert.equal(checksumValid(tle.line1.slice(0, 68) + "0"), false);
});

test("TLE epoch parser handles two-digit year and day of year", () => {
  const tle = sampleTle("26365.50000000");
  const epoch = parseTleEpoch(tle.line1);
  assert.equal(new Date(epoch).toISOString(), "2026-12-31T12:00:00.000Z");
});

test("fresh TLE is accepted as unpropagated data, never as detected satellite", () => {
  const now = Date.UTC(2026, 11, 31, 13, 0, 0);
  const result = inspectTleRecords([sampleTle()], { now });
  assert.equal(result.validCount, 1);
  assert.equal(result.freshCount, 1);
  assert.equal(result.records[0].status, "FRESH_UNPROPAGATED");
  assert.equal(result.propagationPerformed, false);
  assert.equal(result.visibilityCalculated, false);
  assert.equal(result.signalLock, false);
});

test("stale TLE is not fresh and invalid catalog mismatch is rejected", () => {
  const now = Date.UTC(2026, 11, 31, 13, 0, 0);
  const stale = inspectTleRecords([sampleTle("26363.50000000")], { now, maxAgeMs: 24 * 60 * 60 * 1000 });
  assert.equal(stale.records[0].status, "STALE");
  const bad = sampleTle();
  const changedPrefix = bad.line2.slice(0, 68).replace("25544", "25545");
  bad.line2 = withChecksum(changedPrefix);
  const invalid = inspectTleRecords([bad], { now });
  assert.equal(invalid.validCount, 0);
  assert.equal(invalid.records[0].status, "INVALID");
});

test("invalid dates, oversized input and invalid limits fail safely", () => {
  const badEpoch = sampleTle("26367.50000000");
  const invalid = inspectTleRecords([badEpoch], { now: Date.UTC(2026, 11, 31) });
  assert.equal(invalid.validCount, 0);
  const many = Array.from({ length: 501 }, () => sampleTle());
  const capped = inspectTleRecords(many, { now: Date.UTC(2026, 11, 31) });
  assert.equal(capped.inputCount, 500);
  assert.equal(capped.truncated, true);
  assert.throws(() => inspectTleRecords([], { maxAgeMs: 0 }), RangeError);
});
