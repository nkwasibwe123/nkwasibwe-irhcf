"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateEphemerisSourceUrl,
  parseTleText,
  readResponseTextLimited,
  fetchSatelliteEphemeris
} = require("./n-internet-satellite-ephemeris-source");

function withChecksum(prefix) {
  let sum = 0;
  for (const char of prefix) {
    if (/\d/.test(char)) sum += Number(char);
    else if (char === "-") sum += 1;
  }
  return prefix + String(sum % 10);
}

function sampleTle(epoch = "26365.50000000") {
  return [
    "ISS (ZARYA)",
    withChecksum("1 25544U 98067A   " + epoch + "  .00016717  00000-0  30115-3 0  999"),
    withChecksum("2 25544  51.6416  21.1234 0005000  80.0000  40.0000 15.5000000012345")
  ].join("\n");
}

function response(body, { ok = true, contentLength = null } = {}) {
  return {
    ok,
    headers: { get: name => name === "content-length" && contentLength !== null ? String(contentLength) : null },
    text: async () => body
  };
}

test("ephemeris source requires an exact allowlisted HTTPS host", () => {
  const allow = ["celestrak.org"];
  assert.equal(validateEphemerisSourceUrl("https://celestrak.org/NORAD/elements/gp.php?GROUP=stations", allow), false);
  assert.equal(validateEphemerisSourceUrl("https://celestrak.org/feeds/stations.txt", allow), true);
  assert.equal(validateEphemerisSourceUrl("http://celestrak.org/feeds/stations.txt", allow), false);
  assert.equal(validateEphemerisSourceUrl("https://evil.example/feeds/stations.txt", allow), false);
  assert.equal(validateEphemerisSourceUrl("https://user:pass@celestrak.org/data", allow), false);
  assert.equal(validateEphemerisSourceUrl("https://127.0.0.1/data", ["127.0.0.1"]), false);
  assert.equal(validateEphemerisSourceUrl("https://[::1]/data", ["::1"]), false);
  assert.equal(validateEphemerisSourceUrl("https://[2001:db8::1]/data", ["2001:db8::1"]), false);
});

test("parses named and unnamed two-line element records", () => {
  const input = sampleTle() + "\n" + sampleTle().split("\n").slice(1).join("\n");
  const records = parseTleText(input);
  assert.equal(records.length, 2);
  assert.equal(records[0].name, "ISS (ZARYA)");
  assert.equal(records[1].name, null);
});

test("fetches only from allowlisted source and returns fresh unpropagated records", async () => {
  const now = Date.UTC(2026, 11, 31, 13);
  let requestOptions;
  const result = await fetchSatelliteEphemeris({
    url: "https://celestrak.org/feeds/stations.txt",
    allowedHosts: ["celestrak.org"],
    now,
    fetchImpl: async (_url, options) => {
      requestOptions = options;
      return response(sampleTle());
    }
  });
  assert.equal(result.state, "FRESH_EPHEMERIS_AVAILABLE");
  assert.equal(result.fetched, true);
  assert.equal(result.sourceVerified, true);
  assert.equal(result.freshCount, 1);
  assert.equal(result.propagationPerformed, false);
  assert.equal(result.visibilityCalculated, false);
  assert.equal(result.signalLock, false);
  assert.equal(result.internetLive, false);
  assert.equal(requestOptions.redirect, "error");
  assert.equal(requestOptions.method, "GET");
});

test("rejects stale data, oversized responses and HTTP errors safely", async () => {
  const now = Date.UTC(2026, 11, 31, 13);
  const base = {
    url: "https://celestrak.org/feeds/stations.txt",
    allowedHosts: ["celestrak.org"],
    now,
    fetchImpl: async () => response(sampleTle("26363.50000000"))
  };
  const stale = await fetchSatelliteEphemeris(base);
  assert.equal(stale.state, "NO_FRESH_TLE");
  const large = await fetchSatelliteEphemeris({
    ...base,
    fetchImpl: async () => response("", { contentLength: 9999999 })
  });
  assert.equal(large.state, "SOURCE_TOO_LARGE");
  const httpError = await fetchSatelliteEphemeris({
    ...base,
    fetchImpl: async () => response("", { ok: false })
  });
  assert.equal(httpError.state, "SOURCE_HTTP_ERROR");
});

test("does not fetch a source whose host is not allowlisted", async () => {
  let called = false;
  const result = await fetchSatelliteEphemeris({
    url: "https://not-allowed.example/feed.txt",
    allowedHosts: ["celestrak.org"],
    fetchImpl: async () => { called = true; return response(sampleTle()); }
  });
  assert.equal(result.state, "SOURCE_NOT_ALLOWED");
  assert.equal(called, false);
});

test("limits streamed ephemeris bodies before buffering the full response", async () => {
  let cancelled = false;
  const chunks = [new Uint8Array(700), new Uint8Array(700), new Uint8Array(700)];
  const streamed = {
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
      cancel() { cancelled = true; }
    })
  };
  assert.equal(await readResponseTextLimited(streamed, 1024), null);
  assert.equal(cancelled, true);
});

test("decodes bounded streamed ephemeris text correctly", async () => {
  const bytes = new TextEncoder().encode("satellite feed ✓");
  const streamed = {
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 10));
        controller.enqueue(bytes.slice(10));
        controller.close();
      }
    })
  };
  assert.equal(await readResponseTextLimited(streamed, 1024), "satellite feed ✓");
});
