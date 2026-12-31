"use strict";

// Validates externally supplied Two-Line Element sets without claiming visibility,
// RF reception, or internet service. Propagation requires a separately reviewed SGP4 engine.
function checksumValid(line) {
  if (typeof line !== "string" || line.length !== 69 || !/^[12]/.test(line)) return false;
  const expected = Number(line[68]);
  if (!Number.isInteger(expected)) return false;
  let sum = 0;
  for (let i = 0; i < 68; i += 1) {
    const char = line[i];
    if (/[0-9]/.test(char)) sum += Number(char);
    else if (char === "-") sum += 1;
  }
  return sum % 10 === expected;
}

function parseTleEpoch(line1) {
  if (typeof line1 !== "string" || line1.length !== 69) return null;
  const raw = line1.slice(18, 32).trim();
  const match = /^(\d{2})(\d{3})\.(\d{8})$/.exec(raw);
  if (!match) return null;
  const shortYear = Number(match[1]);
  const year = shortYear >= 57 ? 1900 + shortYear : 2000 + shortYear;
  const dayOfYear = Number(match[2]);
  const fraction = Number("0." + match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const maxDay = leap ? 366 : 365;
  if (dayOfYear < 1 || dayOfYear > maxDay) return null;
  const timestamp = Date.UTC(year, 0, 1) + ((dayOfYear - 1) + fraction) * 86400000;
  return Number.isFinite(timestamp) ? timestamp : null;
}

function inspectTleRecords(records, { now = Date.now(), maxAgeMs = 24 * 60 * 60 * 1000, futureToleranceMs = 60 * 60 * 1000 } = {}) {
  if (!Array.isArray(records)) throw new TypeError("TLE records must be an array.");
  if (!Number.isFinite(now) || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0 ||
      !Number.isFinite(futureToleranceMs) || futureToleranceMs < 0) {
    throw new RangeError("TLE time limits are invalid.");
  }
  const inspected = records.slice(0, 500).map((record) => {
    const name = String(record?.name || "").replace(/[\r\n\u0000-\u001f]/g, "").trim().slice(0, 80);
    const line1 = String(record?.line1 || "");
    const line2 = String(record?.line2 || "");
    const line1Valid = checksumValid(line1) && line1[2] === " " && /^1 /.test(line1);
    const line2Valid = checksumValid(line2) && line2[2] === " " && /^2 /.test(line2);
    const catalog1 = line1.slice(2, 7).trim();
    const catalog2 = line2.slice(2, 7).trim();
    const catalogValid = /^\d{1,5}$/.test(catalog1) && catalog1 === catalog2;
    const epochMs = line1Valid ? parseTleEpoch(line1) : null;
    const ageMs = epochMs === null ? null : now - epochMs;
    const fresh = epochMs !== null && ageMs >= -futureToleranceMs && ageMs <= maxAgeMs;
    return Object.freeze({
      name: name || null,
      catalogId: catalogValid ? catalog1 : null,
      epochAt: epochMs === null ? null : new Date(epochMs).toISOString(),
      valid: line1Valid && line2Valid && catalogValid && epochMs !== null,
      fresh: line1Valid && line2Valid && catalogValid && fresh,
      status: !line1Valid || !line2Valid || !catalogValid || epochMs === null
        ? "INVALID" : fresh ? "FRESH_UNPROPAGATED" : "STALE"
    });
  });
  const validCount = inspected.filter((item) => item.valid).length;
  const freshCount = inspected.filter((item) => item.fresh).length;
  return Object.freeze({
    inputCount: Math.min(records.length, 500),
    truncated: records.length > 500,
    validCount,
    freshCount,
    propagationPerformed: false,
    visibilityCalculated: false,
    signalLock: false,
    records: Object.freeze(inspected)
  });
}

module.exports = { checksumValid, parseTleEpoch, inspectTleRecords };
