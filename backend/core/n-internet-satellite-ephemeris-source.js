"use strict";

const net = require("node:net");
const { inspectTleRecords } = require("./n-internet-satellite-ephemeris");

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10000;

function validateEphemerisSourceUrl(value, allowedHosts) {
  const raw = String(value || "").trim();
  if (!raw || !Array.isArray(allowedHosts) || allowedHosts.length === 0) return false;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    const allow = allowedHosts.map(item => String(item).trim().toLowerCase()).filter(Boolean);
    return url.protocol === "https:" &&
      url.port === "" &&
      !url.username && !url.password &&
      !url.search && !url.hash &&
      net.isIP(host) === 0 &&
      host !== "localhost" &&
      allow.includes(host);
  } catch {
    return false;
  }
}

async function readResponseTextLimited(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    return Buffer.byteLength(text, "utf8") > maxBytes ? null : text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parts = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      parts.push(decoder.decode(chunk, { stream: true }));
    }
    parts.push(decoder.decode());
    return parts.join("");
  } finally {
    reader.releaseLock();
  }
}

function parseTleText(text) {
  if (typeof text !== "string") throw new TypeError("Ephemeris response must be text.");
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const records = [];
  let index = 0;
  while (index < lines.length) {
    let name = "";
    if (lines[index] && !/^[12] /.test(lines[index])) {
      name = lines[index].replace(/^0\s*/, "").slice(0, 80);
      index += 1;
    }
    if (index + 1 >= lines.length || !/^1 /.test(lines[index]) || !/^2 /.test(lines[index + 1])) {
      index += 1;
      continue;
    }
    records.push({ name: name || null, line1: lines[index], line2: lines[index + 1] });
    index += 2;
  }
  return records;
}

async function fetchSatelliteEphemeris({
  url,
  allowedHosts,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  maxAgeMs = 24 * 60 * 60 * 1000,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_BYTES
} = {}) {
  const unavailable = state => Object.freeze({
    state, fetched: false, sourceVerified: false, propagationPerformed: false,
    visibilityCalculated: false, signalLock: false, internetLive: false,
    records: Object.freeze([])
  });
  if (!validateEphemerisSourceUrl(url, allowedHosts)) return unavailable("SOURCE_NOT_ALLOWED");
  if (typeof fetchImpl !== "function") return unavailable("FETCH_UNAVAILABLE");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000 ||
      !Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 5 * 1024 * 1024) {
    return unavailable("FETCH_LIMITS_INVALID");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
      headers: { accept: "text/plain, text/*;q=0.9" }
    });
    if (!response || response.ok !== true) return unavailable("SOURCE_HTTP_ERROR");
    const declaredLength = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return unavailable("SOURCE_TOO_LARGE");
    const body = await readResponseTextLimited(response, maxBytes);
    if (body === null) return unavailable("SOURCE_TOO_LARGE");
    const records = parseTleText(body);
    if (!records.length) return unavailable("NO_TLE_RECORDS");
    const inspected = inspectTleRecords(records, { now, maxAgeMs });
    const freshRecords = records.filter((_record, index) => inspected.records[index]?.status === "FRESH_UNPROPAGATED");
    return Object.freeze({
      state: freshRecords.length ? "FRESH_EPHEMERIS_AVAILABLE" : "NO_FRESH_TLE",
      fetched: true,
      sourceVerified: true,
      propagationPerformed: false,
      visibilityCalculated: false,
      signalLock: false,
      internetLive: false,
      fetchedAt: new Date(now).toISOString(),
      inputCount: inspected.inputCount,
      validCount: inspected.validCount,
      freshCount: inspected.freshCount,
      records: Object.freeze(freshRecords.map(record => Object.freeze({
        name: record.name || null, line1: record.line1, line2: record.line2
      })))
    });
  } catch (error) {
    return unavailable(error?.name === "AbortError" ? "SOURCE_TIMEOUT" : "SOURCE_FETCH_FAILED");
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  validateEphemerisSourceUrl,
  parseTleText,
  readResponseTextLimited,
  fetchSatelliteEphemeris
};
