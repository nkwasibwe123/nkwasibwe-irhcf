"use strict";

const { createPublicKey, verify } = require("node:crypto");

function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function buildProvenancePayload({ buildId, sourceRevision, artifact, provenance }) {
  const unsigned = { ...provenance };
  delete unsigned.signature;
  return {
    buildId,
    sourceRevision,
    artifact: {
      digest: artifact.digest,
      reference: artifact.reference,
      sbomDigest: artifact.sbomDigest ?? null,
      builderProviderId: artifact.builderProviderId
    },
    provenance: unsigned
  };
}

function createNativeBuildProvenanceVerifier({ publicKey, keyId, maxAgeMs = 86400000, now = () => Date.now() } = {}) {
  let parsedKey = null;
  try {
    if (typeof publicKey === "string" && publicKey.trim()) {
      const candidate = createPublicKey(publicKey);
      if (candidate.asymmetricKeyType === "ed25519") parsedKey = candidate;
    }
  } catch {
    parsedKey = null;
  }
  const expectedKeyId = String(keyId || "").trim();
  const configured = Boolean(parsedKey && expectedKeyId && typeof now === "function");
  const maxAge = Number.isFinite(Number(maxAgeMs)) ? Math.max(60000, Math.min(2592000000, Number(maxAgeMs))) : 86400000;

  const verifier = ({ buildId, sourceRevision, artifact, provenance } = {}) => {
    if (!configured || typeof buildId !== "string" || !buildId ||
        !artifact || typeof artifact !== "object" || !provenance || typeof provenance !== "object" ||
        Array.isArray(provenance) || provenance.keyId !== expectedKeyId ||
        provenance.builderId !== artifact.builderProviderId ||
        provenance.sourceRevision !== sourceRevision ||
        typeof provenance.issuedAt !== "string" ||
        typeof provenance.signature !== "string" || !/^[A-Za-z0-9_-]{80,120}$/.test(provenance.signature)) return false;
    const issuedAt = Date.parse(provenance.issuedAt);
    let currentTime;
    try { currentTime = now(); } catch { return false; }
    if (!Number.isFinite(issuedAt) || !Number.isFinite(currentTime)) return false;
    const age = currentTime - issuedAt;
    if (age > maxAge || age < -300000) return false;
    let signature;
    try { signature = Buffer.from(provenance.signature, "base64url"); } catch { return false; }
    if (signature.length !== 64) return false;
    try {
      const payload = Buffer.from(canonicalJson(buildProvenancePayload({ buildId, sourceRevision, artifact, provenance })));
      return verify(null, payload, parsedKey, signature);
    } catch {
      return false;
    }
  };
  Object.defineProperty(verifier, "configured", { value: configured, enumerable: true });
  return verifier;
}

module.exports = { canonicalJson, buildProvenancePayload, createNativeBuildProvenanceVerifier };
