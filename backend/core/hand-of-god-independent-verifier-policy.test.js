"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createIndependentVerifierPolicy}=require("./hand-of-god-independent-verifier-policy");

test("rejects the assigned worker when their authenticated user maps to the same agent ID",async()=>{
 let registryCalls=0;
 const policy=createIndependentVerifierPolicy({
  identityRepository:{resolveAgentId:async userId=>userId==="42"?"agent-7":null},
  isRegistryAuthorized:async()=>{registryCalls++;return true;}
 });
 assert.equal(await policy.isAuthorizedVerifier({verifierId:"42",assigneeId:"agent-7",taskCreatorId:"owner-1"}),false);
 assert.equal(registryCalls,0);
});

test("allows a different registered reviewer identity",async()=>{
 const policy=createIndependentVerifierPolicy({
  identityRepository:{resolveAgentId:async userId=>userId==="42"?"agent-7":null},
  isRegistryAuthorized:async details=>details.verifierId==="99"
 });
 assert.equal(await policy.isAuthorizedVerifier({verifierId:"99",assigneeId:"agent-7",taskCreatorId:"owner-1"}),true);
});

test("rejects task creator even if registry callback would approve",async()=>{
 const policy=createIndependentVerifierPolicy({
  identityRepository:{resolveAgentId:async()=>null},
  isRegistryAuthorized:async()=>true
 });
 assert.equal(await policy.isAuthorizedVerifier({verifierId:"owner-1",assigneeId:"agent-7",taskCreatorId:"owner-1"}),false);
});

test("fails closed when identity lookup fails",async()=>{
 const policy=createIndependentVerifierPolicy({
  identityRepository:{resolveAgentId:async()=>{throw new Error("database unavailable");}},
  isRegistryAuthorized:async()=>true
 });
 await assert.rejects(policy.isAuthorizedVerifier({verifierId:"99",assigneeId:"agent-7"}),/database unavailable/);
});
