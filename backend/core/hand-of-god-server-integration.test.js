"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHandOfGodServerIntegration}=require("./hand-of-god-server-integration");

function fakePool(ownerExists=true){
 const queries=[];
 return {
  queries,
  async query(sql,values=[]){
   queries.push({sql,values});
   if(sql.includes("FROM users WHERE id=$1"))return {rows:ownerExists?[{id:values[0]}]:[]};
   return {rows:[]};
  },
  async connect(){
   const client={
    async query(sql,values=[]){queries.push({sql,values});return {rows:[]};},
    release(){}
   };
   return client;
  }
 };
}
test("initializes durable state schema but leaves consent disabled without configured owner",async()=>{
 const pool=fakePool(),integration=createHandOfGodServerIntegration({pool});
 const status=await integration.initialize();
 assert.equal(status.initialized,true);
 assert.equal(status.stateRepository,"ready");
 assert.equal(status.consentRepository,"disabled");
 assert.equal(status.executionEnabled,false);
 assert.equal(integration.getRepositories().consentRepository,null);
});
test("enables consent repository only after configured owner ID resolves to a real user",async()=>{
 const pool=fakePool(true),integration=createHandOfGodServerIntegration({pool,ownerUserId:"123"});
 const status=await integration.initialize();
 assert.equal(status.ownerConfigured,true);
 assert.equal(status.ownerVerified,true);
 assert.equal(status.consentRepository,"ready");
 assert.ok(integration.getRepositories().consentRepository);
 assert.ok(integration.getRepositories().agentIdentityRepository);
 assert.ok(integration.getRepositories().executionEvidenceRepository);
 assert.ok(integration.getRepositories().verifierRegistry);
 assert.equal(status.verifierRegistry,"ready");
 assert.equal(status.executionEvidenceRepository,"ready");
 assert.equal(status.verifierRegistry,"ready");
 assert.equal(status.workerIdentityRepository,"ready");
 const runtimes=integration.getRuntimeServices();
 assert.ok(runtimes.departmentRegistry);
 assert.ok(runtimes.collaborationService);
 assert.equal(typeof runtimes.authorizeDepartmentProposal,"function");
 assert.equal(runtimes.verifyProposalCompletion,undefined);
 assert.equal((await runtimes.collaborationService.getStatus()).initialized,true);
 assert.equal(typeof integration.runWithActor,"function");
 assert.equal(await integration.getRepositories().agentIdentityRepository.resolveAgentId("2"),null);
 assert.ok(pool.queries.some(q=>q.sql.includes("FROM users WHERE id=$1")));
});
test("fails closed when configured owner does not exist",async()=>{
 const integration=createHandOfGodServerIntegration({pool:fakePool(false),ownerUserId:"missing-owner"});
 const status=await integration.initialize();
 assert.equal(status.ownerConfigured,true);
 assert.equal(status.ownerVerified,false);
 assert.equal(status.consentRepository,"disabled");
 assert.equal(integration.getRepositories().consentRepository,null);
 assert.equal(integration.getRepositories().agentIdentityRepository,null);
});
test("rejects malformed configured owner identifiers",()=>{
 assert.throws(()=>createHandOfGodServerIntegration({pool:fakePool(),ownerUserId:"*"}),/valid user ID/);
});
test("does not expose repositories before successful initialization",()=>{
 const integration=createHandOfGodServerIntegration({pool:fakePool()});
 assert.throws(()=>integration.getRepositories(),/not initialized/);
});

test("only enables independent task completion verification when trusted verifier policy is injected",async()=>{
 const integration=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"123",
  isIndependentVerifier:async({verifierId,assigneeId})=>verifierId==="reviewer-9"&&verifierId!==assigneeId
 });
 const status=await integration.initialize();
 assert.equal(status.executionEvidenceRepository,"ready");
 assert.equal(status.independentCompletionVerifier,"owner_managed_registry");
});
