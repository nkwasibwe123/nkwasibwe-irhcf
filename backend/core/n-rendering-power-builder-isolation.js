"use strict";

const { createPublicKey, verify } = require("node:crypto");

function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function createNativeBuilderIsolationVerifier({ publicKey, keyId } = {}) {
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
  const configured = Boolean(parsedKey && expectedKeyId);

  const verifier = (provider, evidence) => {
    if (!configured || !provider || typeof provider.id !== "string" ||
        !evidence || typeof evidence !== "object" || evidence.keyId !== expectedKeyId ||
        typeof evidence.signature !== "string" || !/^[A-Za-z0-9_-]{80,120}$/.test(evidence.signature)) {
      return false;
    }
    const unsignedEvidence = { ...evidence };
    delete unsignedEvidence.signature;
    let signature;
    try { signature = Buffer.from(evidence.signature, "base64url"); } catch { return false; }
    if (signature.length !== 64) return false;
    try {
      const payload = Buffer.from(canonicalJson({ providerId: provider.id, evidence: unsignedEvidence }));
      return verify(null, payload, parsedKey, signature);
    } catch {
      return false;
    }
  };
  Object.defineProperty(verifier, "configured", { value: configured, enumerable: true });
  return verifier;
}

module.exports = { canonicalJson, createNativeBuilderIsolationVerifier };
