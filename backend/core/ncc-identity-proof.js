"use strict";

function createNccIdentityProofVerifier({ pool, bcrypt } = {}) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A database query adapter is required.");
  }
  if (!bcrypt || typeof bcrypt.compare !== "function") {
    throw new TypeError("A password verification adapter is required.");
  }

  async function verifyIdentityProof({ userId, proof } = {}) {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid < 1 || !proof || typeof proof !== "object" ||
        Array.isArray(proof) || proof.method !== "password" ||
        typeof proof.password !== "string" || proof.password.length < 1 ||
        proof.password.length > 1024) return false;

    const result = await pool.query(
      "SELECT password_hash FROM users WHERE id=$1 LIMIT 1",
      [uid]
    );
    const passwordHash = result.rows?.[0]?.password_hash;
    if (typeof passwordHash !== "string" || !passwordHash) return false;
    return (await bcrypt.compare(proof.password, passwordHash)) === true;
  }

  return Object.freeze({ verifyIdentityProof });
}

module.exports = { createNccIdentityProofVerifier };
