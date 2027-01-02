"use strict";

const { createPublicKey, verify } = require("node:crypto");

function canonicalJson(value, ancestors = new Set(), depth = 0) {
  if (depth > 32) throw new TypeError("Canonical JSON nesting limit exceeded.");
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Canonical JSON does not accept non-finite numbers.");
    return JSON.stringify(value);
  }
  if (!value || typeof value !== "object") throw new TypeError("Canonical JSON value is unsupported.");
  if (ancestors.has(value)) throw new TypeError("Canonical JSON does not accept cyclic values.");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.keys(value).length !== value.length ||
          Object.getOwnPropertySymbols(value).length ||
          Object.keys(value).some(key => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) {
        throw new TypeError("Canonical JSON arrays must be dense and contain no extra properties.");
      }
      const items = [];
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !("value" in descriptor)) throw new TypeError("Canonical JSON rejects sparse arrays and accessors.");
        items.push(canonicalJson(descriptor.value, ancestors, depth + 1));
      }
      return "[" + items.join(",") + "]";
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Canonical JSON accepts plain objects only.");
    if (Object.getOwnPropertySymbols(value).length) throw new TypeError("Canonical JSON rejects symbol keys.");
    const keys = Object.keys(value).sort();
    return "{" + keys.map(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) throw new TypeError("Canonical JSON rejects accessors.");
      return JSON.stringify(key) + ":" + canonicalJson(descriptor.value, ancestors, depth + 1);
    }).join(",") + "}";
  } finally {
    ancestors.delete(value);
  }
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

function validDigest(value, nullable = false) {
  return (nullable && value === null) || (typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value));
}

function isPlainDataRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  if (Object.getOwnPropertySymbols(value).length) return false;
  return Object.keys(value).every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return Boolean(descriptor && "value" in descriptor);
  });
}

function validArtifact(artifact) {
  if (!isPlainDataRecord(artifact)) return false;
  const keys = Object.keys(artifact);
  const allowed = ["digest", "reference", "sbomDigest", "builderProviderId"];
  return keys.every(key => allowed.includes(key)) &&
    validDigest(artifact.digest) &&
    (artifact.sbomDigest === undefined || validDigest(artifact.sbomDigest, true)) &&
    typeof artifact.reference === "string" && artifact.reference.length > 0 &&
    artifact.reference.length <= 1024 && !/[\s\u0000-\u001f\u007f]/.test(artifact.reference) &&
    artifact.reference.endsWith("@" + artifact.digest) &&
    typeof artifact.builderProviderId === "string" &&
    /^[a-z0-9][a-z0-9._-]{1,62}$/i.test(artifact.builderProviderId);
}

function validProvenance(provenance, expectedKeyId, sourceRevision, builderId) {
  if (!isPlainDataRecord(provenance)) return false;
  const allowed = ["builderId", "sourceRevision", "keyId", "issuedAt", "signature"];
  if (Object.keys(provenance).length !== allowed.length ||
      Object.keys(provenance).some(key => !allowed.includes(key))) return false;
  return provenance.keyId === expectedKeyId &&
    provenance.builderId === builderId &&
    provenance.sourceRevision === sourceRevision &&
    typeof provenance.issuedAt === "string" &&
    provenance.issuedAt.length <= 64 &&
    typeof provenance.signature === "string" &&
    /^[A-Za-z0-9_-]{86}$/.test(provenance.signature);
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
  const configured = Boolean(parsedKey && /^[a-zA-Z0-9._-]{3,80}$/.test(expectedKeyId) && typeof now === "function");
  const maxAge = Number.isFinite(Number(maxAgeMs)) ? Math.max(60000, Math.min(2592000000, Number(maxAgeMs))) : 86400000;

  const verifier = ({ buildId, sourceRevision, artifact, provenance } = {}) => {
    if (!configured || typeof buildId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(buildId) ||
        typeof sourceRevision !== "string" || sourceRevision.length < 1 || sourceRevision.length > 512 ||
        /[\u0000-\u001f\u007f]/.test(sourceRevision) ||
        !validArtifact(artifact) ||
        !validProvenance(provenance, expectedKeyId, sourceRevision, artifact.builderProviderId)) return false;
    const issuedAt = Date.parse(provenance.issuedAt);
    let currentTime;
    try { currentTime = now(); } catch { return false; }
    if (!Number.isFinite(issuedAt) || !Number.isFinite(currentTime)) return false;
    const age = currentTime - issuedAt;
    if (age > maxAge || age < -300000) return false;
    let signature;
    try { signature = Buffer.from(provenance.signature, "base64url"); } catch { return false; }
    if (signature.length !== 64 || signature.toString("base64url") !== provenance.signature) return false;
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
