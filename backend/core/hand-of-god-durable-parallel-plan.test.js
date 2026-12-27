"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createDurableParallelPlan}=require("./hand-of-god-durable-parallel-plan");

function repository(){
 const rows=new Map();
 return {
  async load(type,id){const value=rows.get(type+":"+id);return value?structuredClone(value):null;},
  async save(input,actorId){
   const key=input.aggregateType+":"+input.aggregateId,old=rows.get(key),revision=old?.revision||0;
   if(revision!==input.expectedRevision){const error=new Error("revision conflict");error.code="STATE_REVISION_CONFLICT";throw error;}
   const value={aggregateType:input.aggregateType,aggregateId:input.aggregateId,revision:revision+1,snapshot:structuredClone(input.snapshot)};
   rows.set(key,value);return {...value,updatedBy:actorId};
  }
 };
}
const options=(repo)=>({repository:repo,planId:"plan-durable",actorIdProvider:()=>"owner-1",maxConcurrency:4});
test("durable parallel plan persists mutations and restores a running plan after restart",async()=>{
 const repo=repository(),first=createDurableParallelPlan(options(repo));
 await first.initialize();
 await first.createPlan({planId:"plan-durable",title:"Durable plan",description:"Persist every stage",createdBy:"owner-1",parts:[
  {partId:"research",title:"Research",instruction:"Collect evidence",requiredOutputs:["summary"]},
  {partId:"build",title:"Build",instruction:"Use research",dependencies:["research"]}
 ]});
 await first.claimReady("plan-durable","worker-a",1);
 await first.submitResult("plan-durable","research","worker-a",{summary:"verified research"},"evidence://research");
 assert.equal(first.getStatus().revision,3);
 const restarted=createDurableParallelPlan(options(repo));
 await restarted.initialize();
 const snapshot=await restarted.getSnapshot("plan-durable");
 assert.equal(snapshot.parts[0].state,"submitted");
 assert.equal(snapshot.parts[0].workerId,"worker-a");
 await restarted.verifyResult("plan-durable","research","reviewer-a",true,"Evidence checked");
 assert.deepEqual((await restarted.claimReady("plan-durable","worker-b",1)).map(part=>part.partId),["build"]);
 assert.equal(restarted.getStatus().revision,5);
});
test("durable parallel plan refuses a snapshot for a different plan identity",async()=>{
 const repo=repository(),first=createDurableParallelPlan(options(repo));
 await first.initialize();
 await first.createPlan({planId:"plan-durable",title:"Durable plan",description:"Persist",createdBy:"owner-1",parts:[
  {partId:"one",title:"One",instruction:"One"}
 ]});
 const snapshot=await first.exportPlanState("plan-durable");
 const mismatchedRepository={
  async load(){return {revision:1,snapshot};},
  async save(){throw new Error("save must not be reached");}
 };
 const wrong=createDurableParallelPlan({...options(mismatchedRepository),planId:"other-plan"});
 await assert.rejects(wrong.initialize(),/identity does not match/);
 assert.equal(wrong.getStatus().initialized,false);
});


test("durable facade hides restore internals and binds every operation to its plan ID",async()=>{
 const plan=createDurableParallelPlan(options(repository()));
 await plan.initialize();
 assert.equal(plan.restorePlanState,undefined);
 assert.throws(()=>plan.createPlan({planId:"different-plan",title:"Wrong",description:"Wrong",createdBy:"owner-1",parts:[
  {partId:"x",title:"X",instruction:"X"}
 ]}),/does not match/);
 await plan.createPlan({planId:"plan-durable",title:"Bound",description:"Bound",createdBy:"owner-1",parts:[
  {partId:"x",title:"X",instruction:"X"}
 ]});
 assert.throws(()=>plan.getSnapshot("different-plan"),/does not match/);
 assert.throws(()=>plan.claimReady("different-plan","worker",1),/does not match/);
});
