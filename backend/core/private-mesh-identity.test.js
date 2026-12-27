"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {createEnrollmentChallenge,verifyEnrollmentProof,evaluatePeerAuthorization}=require("./private-mesh-identity");
test("enrolls an owner node only after a valid Ed25519 challenge signature",()=>{
  const now=Date.parse("2026-12-27T08:00:00Z");
  const challenge=createEnrollmentChallenge({ownerUserId:42,nodeLabel:"Jean phone",now});
  const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");
  const signature=crypto.sign(null,Buffer.from(challenge.message),privateKey).toString("base64");
  const result=verifyEnrollmentProof({challenge,publicKeyPem:publicKey.export({type:"spki",format:"pem"}),signature,ownerUserId:42,now});
  assert.equal(result.verified,true);
  assert.match(result.nodeId,/^[a-f0-9]{64}$/);
});
test("rejects replay, wrong owner, expired challenge and invalid signature",()=>{
  const now=Date.now();
  const challenge=createEnrollmentChallenge({ownerUserId:4,nodeLabel:"owned node",now});
  const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");
  const pem=publicKey.export({type:"spki",format:"pem"});
  const valid=crypto.sign(null,Buffer.from(challenge.message),privateKey).toString("base64");
  assert.equal(verifyEnrollmentProof({challenge,publicKeyPem:pem,signature:valid,ownerUserId:5,now}).code,"OWNER_MISMATCH");
  assert.equal(verifyEnrollmentProof({challenge:{...challenge,expiresAt:new Date(now-1).toISOString()},publicKeyPem:pem,signature:valid,ownerUserId:4,now}).code,"CHALLENGE_EXPIRED");
  assert.equal(verifyEnrollmentProof({challenge,publicKeyPem:pem,signature:Buffer.alloc(64).toString("base64"),ownerUserId:4,now}).code,"SIGNATURE_INVALID");
  assert.equal(verifyEnrollmentProof({challenge:{...challenge,consumed:true},publicKeyPem:pem,signature:valid,ownerUserId:4,now}).code,"CHALLENGE_INVALID_OR_USED");
});
test("peer requests require active owner node, unexpired lease and exact granted scope",()=>{
  const now=Date.now();
  const node={nodeId:"a".repeat(64),ownerUserId:42,status:"active",expiresAt:new Date(now+60000).toISOString(),scopes:["health_read","private_sync"]};
  assert.equal(evaluatePeerAuthorization({node,ownerUserId:42,scope:"health_read",now}).allowed,true);
  assert.equal(evaluatePeerAuthorization({node,ownerUserId:7,scope:"health_read",now}).code,"NODE_OWNER_MISMATCH");
  assert.equal(evaluatePeerAuthorization({node,ownerUserId:42,scope:"task_submit",now}).code,"NODE_SCOPE_NOT_GRANTED");
  assert.equal(evaluatePeerAuthorization({node:{...node,revokedAt:new Date().toISOString()},ownerUserId:42,scope:"health_read",now}).code,"NODE_NOT_ACTIVE");
});
