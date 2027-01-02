"use strict";

const { inspectTleRecords } = require("./n-internet-satellite-ephemeris");
const satelliteJs = require("satellite.js");

const REQUIRED_ENGINE_METHODS = [
  "twoline2satrec", "propagate", "gstime", "eciToEcf",
  "ecfToLookAngles", "degreesToRadians", "radiansToDegrees"
];

function validateEngine(engine) {
  return !!engine && REQUIRED_ENGINE_METHODS.every((name) => typeof engine[name] === "function");
}

function createSatellitePassPredictor({
  satellite = satelliteJs,
  now = Date.now(),
  maxTleAgeMs = 24 * 60 * 60 * 1000,
  minimumElevationDeg = 10,
  horizonSeconds = 24 * 60 * 60,
  sampleStepSeconds = 30
} = {}) {
  return function predictPasses({ records, observer } = {}) {
    const unavailable = (state) => Object.freeze({
      state, propagationPerformed: false, visibilityCalculated: false, signalLock: false,
      internetLive: false, passes: Object.freeze([])
    });
    if (!validateEngine(satellite)) return unavailable("SGP4_ENGINE_UNAVAILABLE");
    if (!Array.isArray(records)) return unavailable("TLE_RECORDS_INVALID");
    if (!observer || !Number.isFinite(observer.latitudeDeg) || observer.latitudeDeg < -90 || observer.latitudeDeg > 90 ||
        !Number.isFinite(observer.longitudeDeg) || observer.longitudeDeg < -180 || observer.longitudeDeg > 180 ||
        !Number.isFinite(observer.altitudeKm ?? 0) || (observer.altitudeKm ?? 0) < -0.5 || (observer.altitudeKm ?? 0) > 10) {
      return unavailable("OBSERVER_INVALID");
    }
    if (!Number.isFinite(now) || !Number.isFinite(maxTleAgeMs) || maxTleAgeMs <= 0 ||
        !Number.isFinite(minimumElevationDeg) || minimumElevationDeg < 0 || minimumElevationDeg > 90 ||
        !Number.isInteger(horizonSeconds) || horizonSeconds < 60 || horizonSeconds > 7 * 24 * 60 * 60 ||
        !Number.isInteger(sampleStepSeconds) || sampleStepSeconds < 5 || sampleStepSeconds > 300 ||
        sampleStepSeconds > horizonSeconds) {
      return unavailable("PREDICTION_LIMITS_INVALID");
    }

    const inspected = inspectTleRecords(records, { now, maxAgeMs: maxTleAgeMs });
    const freshRecords = records.slice(0, 500).filter((record, index) => inspected.records[index]?.status === "FRESH_UNPROPAGATED");
    if (!freshRecords.length) return unavailable("NO_FRESH_TLE");

    let observerGd;
    try {
      observerGd = {
        latitude: satellite.degreesToRadians(observer.latitudeDeg),
        longitude: satellite.degreesToRadians(observer.longitudeDeg),
        height: observer.altitudeKm ?? 0
      };
    } catch {
      return unavailable("OBSERVER_CONVERSION_FAILED");
    }
    if (!Number.isFinite(observerGd.latitude) || !Number.isFinite(observerGd.longitude)) {
      return unavailable("OBSERVER_CONVERSION_FAILED");
    }

    const passes = [];
    let propagationPerformed = false;
    let visibilityCalculated = false;

    const interpolateCrossing = (before, after) => {
      if (!before || !after || before.elevationDeg === after.elevationDeg) return after?.at || null;
      const fraction = (minimumElevationDeg - before.elevationDeg) / (after.elevationDeg - before.elevationDeg);
      if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) return after.at;
      return new Date(before.timeMs + fraction * (after.timeMs - before.timeMs)).toISOString();
    };

    for (const record of freshRecords) {
      let satrec;
      try {
        satrec = satellite.twoline2satrec(record.line1, record.line2);
      } catch {
        continue;
      }
      if (!satrec || satrec.error) continue;

      let openPass = null;
      let peak = null;
      let previousSample = null;
      for (let offset = 0; offset <= horizonSeconds; offset += sampleStepSeconds) {
        const at = new Date(now + offset * 1000);
        let look;
        try {
          const state = satellite.propagate(satrec, at);
          if (!state?.position || !Number.isFinite(state.position.x) ||
              !Number.isFinite(state.position.y) || !Number.isFinite(state.position.z)) {
            if (openPass) { openPass = null; peak = null; }
            previousSample = null;
            continue;
          }
          propagationPerformed = true;
          const gmst = satellite.gstime(at);
          const positionEcf = satellite.eciToEcf(state.position, gmst);
          look = satellite.ecfToLookAngles(observerGd, positionEcf);
        } catch {
          if (openPass) { openPass = null; peak = null; }
          previousSample = null;
          continue;
        }

        const elevationDeg = satellite.radiansToDegrees(look?.elevation);
        const azimuthDeg = (satellite.radiansToDegrees(look?.azimuth) + 360) % 360;
        if (!Number.isFinite(elevationDeg) || elevationDeg < -90 || elevationDeg > 90 ||
            !Number.isFinite(azimuthDeg) || !Number.isFinite(look?.rangeSat) || look.rangeSat <= 0) {
          if (openPass) { openPass = null; peak = null; }
          previousSample = null;
          continue;
        }
        visibilityCalculated = true;

        const currentSample = { timeMs: at.getTime(), at: at.toISOString(), elevationDeg };
        if (elevationDeg >= minimumElevationDeg) {
          if (!openPass) {
            const crossedFromBelow = previousSample && previousSample.elevationDeg < minimumElevationDeg;
            openPass = { startAt: crossedFromBelow ? interpolateCrossing(previousSample, currentSample) : at.toISOString() };
          }
          if (!peak || elevationDeg > peak.elevationDeg) {
            peak = { elevationDeg, at: at.toISOString(), azimuthDeg, rangeKm: look.rangeSat };
          }
        } else if (openPass && peak) {
          const endAt = previousSample && previousSample.elevationDeg >= minimumElevationDeg
            ? interpolateCrossing(previousSample, currentSample)
            : at.toISOString();
          passes.push(Object.freeze({
            name: String(record.name || "").slice(0, 80) || null,
            catalogId: String(record.line1).slice(2, 7).trim(),
            startAt: openPass.startAt,
            endAt,
            peakElevationDeg: Number(peak.elevationDeg.toFixed(3)),
            peakAt: peak.at,
            azimuthAtPeakDeg: Number(peak.azimuthDeg.toFixed(3)),
            rangeAtPeakKm: Number(peak.rangeKm.toFixed(3))
          }));
          openPass = null;
          peak = null;
        }
        previousSample = currentSample;
      }
      if (openPass && peak) {
        passes.push(Object.freeze({
          name: String(record.name || "").slice(0, 80) || null,
          catalogId: String(record.line1).slice(2, 7).trim(),
          startAt: openPass.startAt,
          endAt: null,
          peakElevationDeg: Number(peak.elevationDeg.toFixed(3)),
          peakAt: peak.at,
          azimuthAtPeakDeg: Number(peak.azimuthDeg.toFixed(3)),
          rangeAtPeakKm: Number(peak.rangeKm.toFixed(3)),
          continuesBeyondHorizon: true
        }));
      }
    }

    return Object.freeze({
      state: visibilityCalculated ? "PREDICTION_READY" : "PROPAGATION_FAILED",
      propagationPerformed,
      visibilityCalculated,
      signalLock: false,
      internetLive: false,
      minimumElevationDeg,
      horizonSeconds,
      sampleStepSeconds,
      passes: Object.freeze(passes)
    });
  };
}

module.exports = { validateEngine, createSatellitePassPredictor };
