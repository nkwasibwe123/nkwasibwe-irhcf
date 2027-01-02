"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createSatellitePassPredictor, validateEngine } = require("./n-internet-satellite-pass-predictor");
const { checksumValid } = require("./n-internet-satellite-ephemeris");
const satelliteJs = require("satellite.js");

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
  return {
    name: "TEST SAT",
    line1: withChecksum("1 25544U 98067A   " + epoch + "  .00016717  00000-0  30115-3 0  999"),
    line2: withChecksum("2 25544  51.6416  21.1234 0005000  80.0000  40.0000 15.5000000012345")
  };
}
function fakeEngine() {
  return {
    twoline2satrec: () => ({ error: 0 }),
    propagate: (_satrec, date) => ({ position: { x: date.getTime() / 1000, y: 1, z: 2 } }),
    gstime: () => 0,
    eciToEcf: (position) => position,
    ecfToLookAngles: (_observer, position) => ({
      elevation: position.x % 120 < 60 ? Math.PI / 4 : -Math.PI / 4,
      azimuth: Math.PI / 2,
      rangeSat: 800
    }),
    degreesToRadians: (value) => value * Math.PI / 180,
    radiansToDegrees: (value) => value * 180 / Math.PI
  };
}

test("requires a complete SGP4 engine interface", () => {
  assert.equal(validateEngine(null), false);
  assert.equal(validateEngine(fakeEngine()), true);
});
test("fails closed when SGP4 engine is unavailable", () => {
  const predict = createSatellitePassPredictor({ satellite: null, now: Date.UTC(2026, 11, 31, 13) });
  const result = predict({ records: [sampleTle()], observer: { latitudeDeg: -1.9, longitudeDeg: 30.1 } });
  assert.equal(result.state, "SGP4_ENGINE_UNAVAILABLE");
  assert.equal(result.visibilityCalculated, false);
  assert.deepEqual(result.passes, []);
});
test("rejects invalid observer and stale TLE before propagation", () => {
  const predict = createSatellitePassPredictor({ satellite: fakeEngine(), now: Date.UTC(2026, 11, 31, 13) });
  const invalidObserver = predict({ records: [sampleTle()], observer: { latitudeDeg: 91, longitudeDeg: 30 } });
  assert.equal(invalidObserver.state, "OBSERVER_INVALID");
  const stale = predict({ records: [sampleTle("26363.50000000")], observer: { latitudeDeg: -1.9, longitudeDeg: 30.1 } });
  assert.equal(stale.state, "NO_FRESH_TLE");
  assert.equal(stale.propagationPerformed, false);
});
test("uses supplied SGP4 interface and reports prediction separately from RF lock", () => {
  const now = Date.UTC(2026, 11, 31, 13);
  const predict = createSatellitePassPredictor({ satellite: fakeEngine(), now, horizonSeconds: 120, sampleStepSeconds: 30 });
  const result = predict({ records: [sampleTle()], observer: { latitudeDeg: -1.9, longitudeDeg: 30.1, altitudeKm: 1.5 } });
  assert.equal(result.state, "PREDICTION_READY");
  assert.equal(result.propagationPerformed, true);
  assert.equal(result.visibilityCalculated, true);
  assert.equal(result.signalLock, false);
  assert.equal(result.internetLive, false);
  assert.ok(result.passes.length > 0);
  assert.equal(checksumValid(sampleTle().line1), true);
});
test("rejects unsafe prediction limits", () => {
  const predict = createSatellitePassPredictor({ satellite: fakeEngine(), horizonSeconds: 10 });
  const result = predict({ records: [sampleTle()], observer: { latitudeDeg: 0, longitudeDeg: 0 } });
  assert.equal(result.state, "PREDICTION_LIMITS_INVALID");
});

test("rejects non-array TLE input without throwing", () => {
  const predict = createSatellitePassPredictor({ satellite: fakeEngine(), now: Date.UTC(2026, 11, 31, 13) });
  const result = predict({ records: { line1: "bad" }, observer: { latitudeDeg: 0, longitudeDeg: 0 } });
  assert.equal(result.state, "TLE_RECORDS_INVALID");
  assert.equal(result.visibilityCalculated, false);
  assert.deepEqual(result.passes, []);
});
test("fails closed when coordinate conversion fails", () => {
  const engine = fakeEngine();
  engine.ecfToLookAngles = () => { throw new Error("conversion failed"); };
  const predict = createSatellitePassPredictor({ satellite: engine, now: Date.UTC(2026, 11, 31, 13), horizonSeconds: 120, sampleStepSeconds: 30 });
  const result = predict({ records: [sampleTle()], observer: { latitudeDeg: 0, longitudeDeg: 0 } });
  assert.equal(result.state, "PROPAGATION_FAILED");
  assert.equal(result.propagationPerformed, true);
  assert.equal(result.visibilityCalculated, false);
  assert.equal(result.signalLock, false);
  assert.equal(result.internetLive, false);
  assert.deepEqual(result.passes, []);
});
test("does not bridge a pass across a failed orbital sample", () => {
  const engine = fakeEngine();
  engine.propagate = (_satrec, date) => {
    const seconds = Math.floor(date.getTime() / 1000);
    if (seconds % 120 === 30) return null;
    return { position: { x: seconds, y: 1, z: 2 } };
  };
  const predict = createSatellitePassPredictor({ satellite: engine, now: Date.UTC(2026, 11, 31, 13), horizonSeconds: 180, sampleStepSeconds: 30 });
  const result = predict({ records: [sampleTle()], observer: { latitudeDeg: 0, longitudeDeg: 0 } });
  assert.equal(result.state, "PREDICTION_READY");
  assert.ok(result.passes.every((pass) => pass.startAt && pass.peakAt));
});

test("loads the pinned satellite.js SGP4 implementation and propagates a valid TLE", () => {
  for (const method of ["twoline2satrec", "propagate", "gstime", "eciToEcf", "ecfToLookAngles", "degreesToRadians", "radiansToDegrees"]) {
    assert.equal(typeof satelliteJs[method], "function", method + " must be exported");
  }
  const tle = sampleTle();
  const satrec = satelliteJs.twoline2satrec(tle.line1, tle.line2);
  assert.equal(satrec.error, 0);
  const state = satelliteJs.propagate(satrec, new Date(Date.UTC(2026, 11, 31, 13)));
  assert.ok(state && state.position);
  assert.ok(Number.isFinite(state.position.x));
  assert.ok(Number.isFinite(state.position.y));
  assert.ok(Number.isFinite(state.position.z));
  assert.equal(validateEngine(satelliteJs), true);
});

test("interpolates pass threshold crossings between orbital samples", () => {
  const now = Date.UTC(2026, 11, 31, 13);
  const engine = fakeEngine();
  engine.ecfToLookAngles = (_observer, position) => {
    const offset = position.x - now / 1000;
    return {
      elevation: (offset >= 15 && offset < 75 ? 45 : -45) * Math.PI / 180,
      azimuth: Math.PI / 2,
      rangeSat: 800
    };
  };
  const predict = createSatellitePassPredictor({ satellite: engine, now, horizonSeconds: 120, sampleStepSeconds: 30, minimumElevationDeg: 10 });
  const result = predict({ records: [sampleTle()], observer: { latitudeDeg: 0, longitudeDeg: 0 } });
  assert.equal(result.state, "PREDICTION_READY");
  assert.equal(result.passes.length, 1);
  const startOffset = (Date.parse(result.passes[0].startAt) - now) / 1000;
  const endOffset = (Date.parse(result.passes[0].endAt) - now) / 1000;
  assert.ok(startOffset > 0 && startOffset < 30, "start crossing should be interpolated inside first sample interval");
  assert.ok(endOffset > 60 && endOffset < 90, "end crossing should be interpolated inside the exit sample interval");
  assert.notEqual(startOffset % 30, 0);
  assert.notEqual(endOffset % 30, 0);
});
