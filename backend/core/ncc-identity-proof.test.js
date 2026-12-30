"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNccIdentityProofVerifier } = require("./ncc-identity-proof");

function fixture({ hash = "stored-hash", matches = true } = {}) {
  const calls = [];
  const verifier = createNccIdentityProofVerifier({
    pool: { async query(sql, params) { calls.push({ sql, params }); return { rows: hash ? [{ password_hash: hash }] : [] }; } },
    bcrypt: { async compare(password, stored) { calls.push({ password, stored }); return matches; } }
  });
  return { verifier, calls };
}

test("accepts a correct password for the authenticated account", async () => {
  const { verifier, calls } = fixture();
  assert.equal(await verifier.verifyIdentityProof({ userId: 7, proof: { method: "password", password: "correct horse battery staple" } }), true);
  assert.deepEqual(calls[0].params, [7]);
  assert.equal(calls[1].stored, "stored-hash");
});

test("rejects an incorrect password", async () => {
  const { verifier } = fixture({ matches: false });
  assert.equal(await verifier.verifyIdentityProof({ userId: 7, proof: { method: "password", password: "wrong" } }), false);
});

test("rejects malformed proofs before database access", async () => {
  const { verifier, calls } = fixture();
  for (const input of [
    { userId: 0, proof: { method: "password", password: "x" } },
    { userId: 7, proof: { method: "password", password: "" } },
    { userId: 7, proof: { method: "google", token: "x" } },
    { userId: 7, proof: ["password"] }
  ]) assert.equal(await verifier.verifyIdentityProof(input), false);
  assert.equal(calls.length, 0);
});

test("rejects accounts without a password hash", async () => {
  const { verifier, calls } = fixture({ hash: "" });
  assert.equal(await verifier.verifyIdentityProof({ userId: 7, proof: { method: "password", password: "x" } }), false);
  assert.equal(calls.length, 1);
});
