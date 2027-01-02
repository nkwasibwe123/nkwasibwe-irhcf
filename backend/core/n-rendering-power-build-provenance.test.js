"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, sign } = require("node:crypto");
const { canonicalJson, buildProvenancePayload, createNativeBuildProvenanceVerifier } = require("./n-rendering-power-build-provenance");

function fixture() {
  const pair = generateKeyPairSync("ed25519");
  const artifact = {
    digest: "sha256:" + "a".repeat(64),
    reference: "registry.local/app@sha256:" + "a".repeat(64),
    sbomDigest: "sha256:" + "b".repeat(64),
    builderProviderId: "local-builder"
  };
  const provenance = {
    builderId: "local-builder",
    sourceRevision: "main-abc123",
    keyId: "test-build-key",
    issuedAt: new Date().toISOString()
  };
  const payload = buildProvenancePayload({ buildId: "build-1", sourceRevision: "main-abc123", artifact, provenance });
  provenance.signature = sign(null, Buffer.from(canonicalJson(payload)), pair.privateKey).toString("base64url");
  return {
    artifact,
    provenance,
    publicKey: pair.publicKey,
    verifier: createNativeBuildProvenanceVerifier({ publicKey: pair.publicKey.export({ type: "spki", format: "pem" }), keyId: "test-build-key" })
  };
}

test("signed build provenance verifies exact build, source, builder and immutable artifact digest", () => {
  const f = fixture();
  assert.equal(f.verifier.configured, true);
  assert.equal(f.verifier({ buildId: "build-1", sourceRevision: "main-abc123", artifact: f.artifact, provenance: f.provenance }), true);
  assert.equal(f.verifier({ buildId: "build-2", sourceRevision: "main-abc123", artifact: f.artifact, provenance: f.provenance }), false);
  assert.equal(f.verifier({ buildId: "build-1", sourceRevision: "other-commit", artifact: f.artifact, provenance: f.provenance }), false);
  assert.equal(f.verifier({ buildId: "build-1", sourceRevision: "main-abc123", artifact: { ...f.artifact, digest: "sha256:" + "c".repeat(64) }, provenance: f.provenance }), false);
});

test("signed build provenance rejects changed SBOM, builder, key and malformed signatures", () => {
  const f = fixture();
  assert.equal(f.verifier({ buildId: "build-1", sourceRevision: "main-abc123", artifact: { ...f.artifact, sbomDigest: null }, provenance: f.provenance }), false);
  assert.equal(f.verifier({ buildId: "build-1", sourceRevision: "main-abc123", artifact: { ...f.artifact, builderProviderId: "other-builder" }, provenance: f.provenance }), false);
  assert.equal(f.verifier({ buildId: "build-1", sourceRevision: "main-abc123", artifact: f.artifact, provenance: { ...f.provenance, keyId: "other-key" } }), false);
  assert.equal(f.verifier({ buildId: "build-1", sourceRevision: "main-abc123", artifact: f.artifact, provenance: { ...f.provenance, signature: "bad" } }), false);
});

test("provenance verifier fails closed without a trusted Ed25519 key", () => {
  const verifier = createNativeBuildProvenanceVerifier({ publicKey: "", keyId: "missing-key" });
  assert.equal(verifier.configured, false);
  assert.equal(verifier({}), false);
});

test("provenance verifier rejects expired and future-dated attestations", () => {
  const f = fixture();
  const old = { ...f.provenance, issuedAt: new Date(Date.now() - 90000000).toISOString() };
  const future = { ...f.provenance, issuedAt: new Date(Date.now() + 600000).toISOString() };
  assert.equal(f.verifier({ buildId: "build-1", sourceRevision: "main-abc123", artifact: f.artifact, provenance: old }), false);
  assert.equal(f.verifier({ buildId: "build-1", sourceRevision: "main-abc123", artifact: f.artifact, provenance: future }), false);
  const invalidClock = createNativeBuildProvenanceVerifier({
    publicKey: f.publicKey.export({ type: "spki", format: "pem" }),
    keyId: "test-build-key",
    now: () => Number.NaN
  });
  assert.equal(invalidClock.configured, true);
  assert.equal(invalidClock({ buildId: "build-1", sourceRevision: "main-abc123", artifact: f.artifact, provenance: f.provenance }), false);
});

test("provenance verifier fails closed when its trusted clock is invalid or throws", () => {
  const pair = generateKeyPairSync("ed25519");
  const artifact = { digest: "sha256:" + "a".repeat(64), reference: "registry.local/app@sha256:" + "a".repeat(64), sbomDigest: null, builderProviderId: "local-builder" };
  const provenance = { builderId: "local-builder", sourceRevision: "main-abc123", keyId: "clock-test-key", issuedAt: "2027-01-01T00:00:00.000Z" };
  const payload = buildProvenancePayload({ buildId: "build-clock", sourceRevision: "main-abc123", artifact, provenance });
  provenance.signature = sign(null, Buffer.from(canonicalJson(payload)), pair.privateKey).toString("base64url");
  const publicKey = pair.publicKey.export({ type: "spki", format: "pem" });
  const args = { buildId: "build-clock", sourceRevision: "main-abc123", artifact, provenance };
  const invalidClock = createNativeBuildProvenanceVerifier({ publicKey, keyId: "clock-test-key", now: () => Number.NaN });
  assert.equal(invalidClock.configured, true);
  assert.equal(invalidClock(args), false);
  const throwingClock = createNativeBuildProvenanceVerifier({ publicKey, keyId: "clock-test-key", now: () => { throw new Error("clock unavailable"); } });
  assert.equal(throwingClock.configured, true);
  assert.equal(throwingClock(args), false);
});


test("provenance verifier rejects malformed artifact references, digests and unknown fields", () => {
  const f = fixture();
  const args = { buildId: "build-1", sourceRevision: "main-abc123", artifact: f.artifact, provenance: f.provenance };
  assert.equal(f.verifier({ ...args, artifact: { ...f.artifact, digest: "sha256:bad" } }), false);
  assert.equal(f.verifier({ ...args, artifact: { ...f.artifact, reference: "registry.local/app latest" } }), false);
  assert.equal(f.verifier({ ...args, artifact: { ...f.artifact, reference: "registry.local/app@sha256:" + "c".repeat(64) } }), false);
  assert.equal(f.verifier({ ...args, artifact: { ...f.artifact, reference: "registry.local/app", extra: true } }), false);
  assert.equal(f.verifier({ ...args, provenance: { ...f.provenance, unexpected: "field" } }), false);
  assert.equal(f.verifier({ ...args, buildId: "bad id" }), false);
});

test("canonical provenance JSON rejects unsupported and non-finite values", () => {
  assert.throws(() => canonicalJson({ value: undefined }), /unsupported object value/);
  assert.throws(() => canonicalJson([Number.NaN]), /non-finite numbers/);
  assert.throws(() => canonicalJson({ value: 1n }), /unsupported object value/);
});


test("canonical provenance JSON rejects sparse arrays, cycles and accessor properties", () => {
  const sparse = [];
  sparse.length = 2;
  sparse[1] = "value";
  assert.throws(() => canonicalJson(sparse), /dense/);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalJson(cyclic), /cyclic/);
  const accessor = {};
  Object.defineProperty(accessor, "value", { enumerable: true, get() { throw new Error("must not execute"); } });
  assert.throws(() => canonicalJson(accessor), /accessors/);
});
