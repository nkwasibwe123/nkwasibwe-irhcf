"use strict";

const zlib = require("node:zlib");

const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateNInternetDataSaver } = require("./n-internet-data-saver");

const enabled = { userOptIn: true, ownerEnabled: true, contentType: "application/json", sizeBytes: 4096, compressionSupported: true };

test("data saver is disabled unless both user and owner opt in", () => {
  assert.equal(evaluateNInternetDataSaver({ ...enabled, userOptIn: false }).allowed, false);
  assert.equal(evaluateNInternetDataSaver({ ...enabled, ownerEnabled: false }).allowed, false);
});
test("TLS opaque and encrypted content is never modified", () => {
  for (const fields of [{ tlsOpaque: true }, { encrypted: true }, { contentEncoding: "encrypted" }]) {
    const result = evaluateNInternetDataSaver({ ...enabled, ...fields });
    assert.equal(result.action, "unchanged");
    assert.equal(result.allowed, false);
  }
});
test("opted-in text may be passed to a supported application compression boundary", () => {
  const result = evaluateNInternetDataSaver(enabled);
  assert.equal(result.action, "compress_text_at_application_boundary");
  assert.equal(result.estimatedSavingsBytes, 0);
  assert.equal(result.requiresMeasurement, true);
});
test("already compressed content remains unchanged", () => {
  const result = evaluateNInternetDataSaver({ ...enabled, contentEncoding: "br" });
  assert.equal(result.action, "unchanged");
});
test("budget exhaustion fails closed", () => {
  assert.equal(evaluateNInternetDataSaver({ ...enabled, budgetRemainingBytes: 100 }).allowed, false);
});
test("media adaptation is only offered when explicitly supported", () => {
  const result = evaluateNInternetDataSaver({ ...enabled, contentType: "image/jpeg", mediaAdaptationSupported: true });
  assert.equal(result.action, "offer_lower_media_quality");
});
test("batching requires idempotency and deduplication requires verified digest", () => {
  assert.equal(evaluateNInternetDataSaver({ ...enabled, compressionSupported: false, batchable: true }).action, "unchanged");
  assert.equal(evaluateNInternetDataSaver({ ...enabled, compressionSupported: false, batchable: true, operationIsIdempotent: true }).action, "batch_idempotent_updates");
  assert.equal(evaluateNInternetDataSaver({ ...enabled, compressionSupported: false, deduplicationSupported: true }).action, "unchanged");
  assert.equal(evaluateNInternetDataSaver({ ...enabled, compressionSupported: false, deduplicationSupported: true, contentDigestVerified: true }).action, "deduplicate_verified_content");
});
test("invalid sizes and budgets are rejected", () => {
  assert.throws(() => evaluateNInternetDataSaver({ ...enabled, sizeBytes: -1 }), RangeError);
  assert.throws(() => evaluateNInternetDataSaver({ ...enabled, budgetRemainingBytes: 1.5 }), RangeError);
});

test("application-boundary gzip compression is measured and requires both opt-ins", () => {
  const { compressNInternetTextPayload } = require("./n-internet-data-saver");
  const body = "Nkwasibwe IRHCF offline-first content ".repeat(300);
  const result = compressNInternetTextPayload({
    body, contentType: "text/plain; charset=utf-8", userOptIn: true, ownerEnabled: true, acceptEncoding: "br, gzip"
  });
  assert.equal(result.applied, true);
  assert.equal(result.contentEncoding, "gzip");
  assert.ok(result.outputBytes < result.inputBytes);
  assert.equal(result.savingsBytes, result.inputBytes - result.outputBytes);
  assert.equal(zlib.gunzipSync(result.body).toString("utf8"), body);
  const disabled = compressNInternetTextPayload({ body, contentType: "text/plain", userOptIn: true, ownerEnabled: false, acceptEncoding: "gzip" });
  assert.equal(disabled.applied, false);
  assert.equal(disabled.reason, "data_saver_not_explicitly_enabled");
});

test("application-boundary compression leaves encrypted, already encoded and oversized payloads unchanged", () => {
  const { compressNInternetTextPayload } = require("./n-internet-data-saver");
  const body = "x".repeat(4096);
  for (const options of [
    { tlsOpaque: true },
    { encrypted: true },
    { contentEncoding: "br" },
    { maxPayloadBytes: 100 }
  ]) {
    const result = compressNInternetTextPayload({
      body, contentType: "text/plain", userOptIn: true, ownerEnabled: true, acceptEncoding: "gzip", ...options
    });
    assert.equal(result.applied, false);
    assert.equal(result.body.toString("utf8"), body);
  }
});

test("gzip negotiation honors q-values and rejects clients without gzip support", () => {
  const { acceptsGzip, compressNInternetTextPayload } = require("./n-internet-data-saver");
  assert.equal(acceptsGzip("br, gzip"), true);
  assert.equal(acceptsGzip("gzip;q=0"), false);
  assert.equal(acceptsGzip("gzip;q=0.5"), true);
  assert.equal(acceptsGzip("br, deflate"), false);
  const result = compressNInternetTextPayload({
    body: "x".repeat(4096), contentType: "text/plain",
    userOptIn: true, ownerEnabled: true, acceptEncoding: "gzip;q=0"
  });
  assert.equal(result.applied, false);
  assert.equal(result.reason, "client_does_not_accept_gzip");
});
