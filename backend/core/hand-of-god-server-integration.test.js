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
 const pool=fakePool(true),integration=createHandOfGodServerIntegration({pool,ownerUserId:"owner-123"});
 const status=await integration.initialize();
 assert.equal(status.ownerConfigured,true);
 assert.equal(status.ownerVerified,true);
 assert.equal(status.consentRepository,"ready");
 assert.ok(integration.getRepositories().consentRepository);
 const runtimes=integration.getRuntimeServices();
 assert.ok(runtimes.departmentRegistry);
 assert.ok(runtimes.collaborationService);
 assert.equal(typeof runtimes.authorizeDepartmentProposal,"function");
 assert.equal(runtimes.verifyProposalCompletion,undefined);
 assert.equal((await runtimes.collaborationService.getStatus()).initialized,true);
 assert.equal(typeof integration.runWithActor,"function");
 // A configured owner ID must not silently authenticate calls made outside
 // an explicit request/startup actor context.
 await assert.rejects(
  runtimes.collaborationService.registerAgent({agentId:"unscoped-agent",roleId:"implementation_engineer"}),
  /authenticatedActorId/
 );
 await integration.runWithActor("owner-123", async () => {
  const agent=await runtimes.collaborationService.registerAgent({
   agentId:"scoped-agent",roleId:"implementation_engineer"
  });
  assert.equal(agent.agentId,"scoped-agent");
 });
 assert.ok(pool.queries.some(q=>q.sql.includes("FROM users WHERE id=$1")));
});
test("fails closed when configured owner does not exist",async()=>{
 const integration=createHandOfGodServerIntegration({pool:fakePool(false),ownerUserId:"missing-owner"});
 const status=await integration.initialize();
 assert.equal(status.ownerConfigured,true);
 assert.equal(status.ownerVerified,false);
 assert.equal(status.consentRepository,"disabled");
 assert.equal(integration.getRepositories().consentRepository,null);
});
test("rejects malformed configured owner identifiers",()=>{
 assert.throws(()=>createHandOfGodServerIntegration({pool:fakePool(),ownerUserId:"*"}),/valid user ID/);
});
test("does not expose repositories before successful initialization",()=>{
 const integration=createHandOfGodServerIntegration({pool:fakePool()});
 assert.throws(()=>integration.getRepositories(),/not initialized/);
});
