"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createDurableParallelPlan}=require("./hand-of-god-durable-parallel-plan");
const {createDurableParallelWorkExecutor}=require("./hand-of-god-durable-parallel-executor");
const {createWorkforceRegistry}=require("./hand-of-god-agent-workforce");
const {createWorkforceWorkerAdapter}=require("./hand-of-god-workforce-worker-adapter");

function repository(){
 const rows=new Map();
 return {
  async load(type,id){const row=rows.get(type+":"+id);return row?structuredClone(row):null;},
  async save(input,actorId){
   const key=input.aggregateType+":"+input.aggregateId,old=rows.get(key),revision=old?.revision||0;
   if(revision!==input.expectedRevision){const error=new Error("revision conflict");error.code="STATE_REVISION_CONFLICT";throw error;}
   const row={aggregateType:input.aggregateType,aggregateId:input.aggregateId,revision:revision+1,snapshot:structuredClone(input.snapshot),updatedBy:actorId};
   rows.set(key,row);return row;
  }
 };
}
async function fixture({denyConsent=false,reviewerId="reviewer-1"}={}){
 const plan=createDurableParallelPlan({
  repository:repository(),planId:"durable-plan",actorIdProvider:()=>"owner-1",maxConcurrency:2
 });
 await plan.initialize();
 await plan.createPlan({
  planId:"durable-plan",title:"Durable execution",description:"Research and implement with evidence",
  createdBy:"owner-1",maxConcurrency:2,parts:[
   {partId:"research",title:"Research",instruction:"Collect source-backed research",departmentId:"intelligence_research",requiredCapabilities:["research"],requiredOutputs:["summary"]},
   {partId:"implementation",title:"Implementation",instruction:"Implement the approved design",departmentId:"software_systems",requiredCapabilities:["software"],requiredOutputs:["result"],dependencies:["research"]}
  ]
 });
 const workforce=createWorkforceRegistry();
 workforce.registerAgent({agentId:"researcher-1",roleId:"research_analyst",capacity:1});
 workforce.registerAgent({agentId:"engineer-1",roleId:"implementation_engineer",capacity:1});
 const grants=new Map();
 for(const workerId of ["researcher-1","engineer-1"]) for(const partId of ["research","implementation"]){
  const grantId=workerId+":"+partId;
  grants.set(grantId,{requesterId:workerId,resource:"durable-plan",action:"run_authorized_test",scope:"selected_project",targetId:partId});
 }
 const consentRuntime={async authorize(input){
  const grant=grants.get(input.grantId);
  const allowed=!denyConsent&&!!grant&&Object.entries(grant).every(([key,value])=>input[key]===value);
  return {allowed,grantId:allowed?input.grantId:null,reason:"scope_mismatch"};
 }};
 const underlying={async runPart({part,workerId,authorization}){
  return {output:{[part.requiredOutputs[0]]:workerId+" completed "+part.partId},evidenceRef:"sandbox-evidence:"+part.partId,grantId:authorization.grantId};
 }};
 const workerAdapter=createWorkforceWorkerAdapter({workforceRegistry:workforce,workerAdapter:underlying});
 const executor=createDurableParallelWorkExecutor({
  runtime:plan,consentRuntime,workerAdapter,mergeActorId:"owner-1",
  grantIdForPart:(part,workerId)=>workerId+":"+part.partId,
  workerForPart:part=>part.departmentId==="intelligence_research"?"researcher-1":"engineer-1",
  verifierAdapter:{async verifyPart({workerId}){return {accepted:true,verifierId:reviewerId,reason:"Evidence independently checked"};}}
 });
 return {plan,workforce,executor};
}

test("executes dependency waves through async durable mutations and merges verified evidence",async()=>{
 const {plan,workforce,executor}=await fixture();
 const result=await executor.runPlan("durable-plan",["researcher-1","engineer-1"],"task-77");
 assert.equal(result.partCount,2);
 assert.equal(result.outputs.summary,"researcher-1 completed research");
 assert.equal(result.outputs.result,"engineer-1 completed implementation");
 assert.equal((await plan.getSnapshot("durable-plan")).state,"completed");
 assert.equal(workforce.getAgent("researcher-1").activeAssignments,0);
 assert.equal(workforce.getAgent("engineer-1").activeAssignments,0);
 assert.ok(plan.getStatus().revision>=8);
});

test("fails closed and durably cancels when per-part owner consent is denied",async()=>{
 const {plan,executor}=await fixture({denyConsent:true});
 await assert.rejects(executor.runPlan("durable-plan",["researcher-1"]),/Owner consent denied/);
 assert.equal((await plan.getSnapshot("durable-plan")).state,"cancelled");
});

test("rejects self-verification and durably cancels the plan",async()=>{
 const {plan,executor}=await fixture({reviewerId:"researcher-1"});
 await assert.rejects(executor.runPlan("durable-plan",["researcher-1"]),/cannot independently verify/);
 assert.equal((await plan.getSnapshot("durable-plan")).state,"cancelled");
});
