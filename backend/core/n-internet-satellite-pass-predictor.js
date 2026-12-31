"use strict";

const { inspectTleRecords } = require("./n-internet-satellite-ephemeris");

const REQUIRED_ENGINE_METHODS = [
  "twoline2satrec", "propagate", "gstime", "eciToEcf",
  "ecfToLookAngles", "degreesToRadians", "radiansToDegrees"
];

function validateEngine(engine) {
  return !!engine && REQUIRED_ENGINE_METHODS.every((name) => typeof engine[name] === "function");
}

function createSatellitePassPredictor({
  satellite,
  now = Date.now(),
  maxTleAgeMs = 24 * 60 * 60 * 1000,
  minimumElevationDeg = 10,
  horizonSeconds = 24 * 60 * 60,
  sampleStepSeconds = 30
} = {}) {
  return function predictPasses({ records, observer } = {}) {
    if (!validateEngine(satellite)) {
      return Object.freeze({ state: "SGP4_ENGINE_UNAVAILABLE", propagationPerformed: false, visibilityCalculated: false, passes: [] });
    }
    if (!observer || !Number.isFinite(observer.latitudeDeg) || observer.latitudeDeg < -90 || observer.latitudeDeg > 90 ||
        !Number.isFinite(observer.longitudeDeg) || observer.longitudeDeg < -180 || observer.longitudeDeg > 180 ||
        !Number.isFinite(observer.altitudeKm ?? 0) || (observer.altitudeKm ?? 0) < -0.5 || (observer.altitudeKm ?? 0) > 10) {
      return Object.freeze({ state: "OBSERVER_INVALID", propagationPerformed: false, visibilityCalculated: false, passes: [] });
    }
    if (!Number.isFinite(now) || !Number.isFinite(maxTleAgeMs) || maxTleAgeMs <= 0 ||
        !Number.isFinite(minimumElevationDeg) || minimumElevationDeg < 0 || minimumElevationDeg > 90 ||
        !Number.isInteger(horizonSeconds) || horizonSeconds < 60 || horizonSeconds > 7 * 24 * 60 * 60 ||
        !Number.isInteger(sampleStepSeconds) || sampleStepSeconds < 5 || sampleStepSeconds > 300 ||
        sampleStepSeconds > horizonSeconds) {
      return Object.freeze({ state: "PREDICTION_LIMITS_INVALID", propagationPerformed: false, visibilityCalculated: false, passes: [] });
    }

    const inspected = inspectTleRecords(records, { now, maxAgeMs: maxTleAgeMs });
    const freshRecords = (records || []).slice(0, 500).filter((record, index) => inspected.records[index]?.status === "FRESH_UNPROPAGATED");
    if (!freshRecords.length) {
      return Object.freeze({ state: "NO_FRESH_TLE", propagationPerformed: false, visibilityCalculated: false, passes: [] });
    }

    const observerGd = {
      latitude: satellite.degreesToRadians(observer.latitudeDeg),
      longitude: satellite.degreesToRadians(observer.longitudeDeg),
      height: observer.altitudeKm ?? 0
    };
    const passes = [];
    let propagationPerformed = false;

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
      for (let offset = 0; offset <= horizonSeconds; offset += sampleStepSeconds) {
        const at = new Date(now + offset * 1000);
        let state;
        try {
          state = satellite.propagate(satrec, at);
        } catch {
          state = null;
        }
        if (!state?.position || !Number.isFinite(state.position.x) ||
            !Number.isFinite(state.position.y) || !Number.isFinite(state.position.z)) {
          continue;
        }
        propagationPerformed = true;
        const gmst = satellite.gstime(at);
        const positionEcf = satellite.eciToEcf(state.position, gmst);
        const look = satellite.ecfToLookAngles(observerGd, positionEcf);
        const elevationDeg = satellite.radiansToDegrees(look.elevation);
        const azimuthDeg = (satellite.radiansToDegrees(look.azimuth) + 360) % 360;
        if (!Number.isFinite(elevationDeg) || !Number.isFinite(azimuthDeg) || !Number.isFinite(look.rangeSat)) continue;
        if (elevationDeg >= minimumElevationDeg) {
          if (!openPass) openPass = { startAt: at.toISOString(), peakElevationDeg: elevationDeg, peakAt: at.toISOString(), azimuthAtPeakDeg: azimuthDeg, rangeAtPeakKm: look.rangeSat };
          if (!peak || elevationDeg > peak.elevationDeg) peak = { elevationDeg, at: at.toISOString(), azimuthDeg, rangeKm: look.rangeSat };
        } else if (openPass) {
          passes.push(Object.freeze({
            name: String(record.name || "").slice(0, 80) || null,
            catalogId: String(record.line1).slice(2, 7).trim(),
            startAt: openPass.startAt,
            endAt: at.toISOString(),
            peakElevationDeg: Number(peak.elevationDeg.toFixed(3)),
            peakAt: peak.at,
            azimuthAtPeakDeg: Number(peak.azimuthDeg.toFixed(3)),
            rangeAtPeakKm: Number(peak.rangeKm.toFixed(3))
          }));
          openPass = null;
          peak = null;
        }
      }
      if (openPass) {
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
      state: propagationPerformed ? "PREDICTION_READY" : "PROPAGATION_FAILED",
      propagationPerformed,
      visibilityCalculated: propagationPerformed,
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
