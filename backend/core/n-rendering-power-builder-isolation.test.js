"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, sign } = require("node:crypto");
const { canonicalJson, createNativeBuilderIsolationVerifier } = require("./n-rendering-power-builder-isolation");

function unsignedEvidence() {
  return {
    profile: "rootless-container",
    verifiedAt: "2027-01-01T00:00:00.000Z",
    auditReference: "audit://host-isolation/host-01",
    keyId: "host-verifier-01",
    hostBoundaryVerified: true,
    networkEgressPolicy: "deny-by-default",
    ephemeralWorkspace: true,
    readOnlyRootFilesystem: true,
    noNewPrivileges: true,
    dropAllCapabilities: true,
    dockerSocketMounted: false,
    hostPathMounts: false,
    credentialIsolation: true,
    networkNamespaceIsolated: true,
    processNamespaceIsolated: true,
    mountNamespaceIsolated: true,
    resourceLimits: { cpuMillis: 2000, memoryMiB: 2048, diskMiB: 4096, pids: 256 }
  };
}

test("native builder isolation verifier accepts only matching Ed25519-signed host evidence", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const provider = { id: "local-builder" };
  const signEvidence = evidence => {
    const payload = Buffer.from(canonicalJson({ providerId: provider.id, evidence }));
    return { ...evidence, signature: sign(null, payload, privateKey).toString("base64url") };
  };
  const signed = signEvidence(unsignedEvidence());
  const verifier = createNativeBuilderIsolationVerifier({
    publicKey: publicKey.export({ type: "spki", format: "pem" }),
    keyId: "host-verifier-01",
    now: () => Date.parse("2027-01-01T01:00:00.000Z")
  });
  assert.equal(verifier.configured, true);
  assert.equal(verifier(provider, signed), true);
  assert.equal(verifier({ id: "other-builder" }, signed), false);
  assert.equal(verifier(provider, { ...signed, networkEgressPolicy: "allow-all" }), false);
  assert.equal(verifier(provider, { ...signed, keyId: "other-key" }), false);
  assert.equal(verifier(provider, { ...signed, signature: "invalid" }), false);
  assert.equal(verifier(provider, signEvidence({ ...unsignedEvidence(), verifiedAt: "2026-12-30T00:00:00.000Z" })), false);
  assert.equal(verifier(provider, signEvidence({ ...unsignedEvidence(), verifiedAt: "2027-01-02T00:00:00.000Z" })), false);
  const invalidClock = createNativeBuilderIsolationVerifier({
    publicKey: publicKey.export({ type: "spki", format: "pem" }),
    keyId: "host-verifier-01",
    now: () => Number.NaN
  });
  assert.equal(invalidClock.configured, true);
  assert.equal(invalidClock(provider, signed), false);
});

test("native builder isolation verifier remains unconfigured without a valid Ed25519 public key and key ID", () => {
  const missing = createNativeBuilderIsolationVerifier();
  const malformed = createNativeBuilderIsolationVerifier({ publicKey: "not-a-key", keyId: "host-verifier-01" });
  assert.equal(missing.configured, false);
  assert.equal(malformed.configured, false);
  assert.equal(missing({ id: "local-builder" }, unsignedEvidence()), false);
  assert.equal(malformed({ id: "local-builder" }, unsignedEvidence()), false);
});
