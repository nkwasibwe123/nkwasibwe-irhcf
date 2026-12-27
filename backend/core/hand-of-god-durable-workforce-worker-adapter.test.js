"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createDurableWorkforceWorkerAdapter}=require("./hand-of-god-durable-workforce-worker-adapter");

test("commits workforce capacity before running and releases it after success",async()=>{
 const calls=[];
 const adapter=createDurableWorkforceWorkerAdapter({
  collaborationService:{
   listAgents:async()=>[{agentId:"agent-1",departmentId:"software_systems",capabilities:["testing","review"]}],
   reserveAgentTask:async input=>calls.push({reserved:input}),
   releaseAgentTask:async id=>calls.push({released:id})
  },
  workerAdapter:{runPart:async input=>{calls.push({ran:input.part.partId});return{output:{ok:true},evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174000"};}}
 });
 const result=await adapter.runPart({
  planId:"plan-1",workerId:"agent-1",
  part:{partId:"part-1",departmentId:"software_systems",requiredCapabilities:["testing"]}
 });
 assert.equal(result.output.ok,true);
 assert.equal(calls.length,3);
 assert.ok(calls[0].reserved.reservationId.startsWith("hogpart-"));
 assert.deepEqual(calls[1],{ran:"part-1"});
 assert.equal(calls[2].released,calls[0].reserved.reservationId);
});

test("releases workforce capacity even when sandbox execution fails",async()=>{
 const calls=[];
 const adapter=createDurableWorkforceWorkerAdapter({
  collaborationService:{
   listAgents:async()=>[{agentId:"agent-1",departmentId:"software_systems",capabilities:["testing"]}],
   reserveAgentTask:async input=>calls.push(input.reservationId),
   releaseAgentTask:async id=>calls.push("released:"+id)
  },
  workerAdapter:{runPart:async()=>{throw new Error("runner failed");}}
 });
 await assert.rejects(adapter.runPart({
  planId:"plan-1",workerId:"agent-1",
  part:{partId:"part-1",departmentId:"software_systems",requiredCapabilities:["testing"]}
 }),/runner failed/);
 assert.equal(calls.length,2);
 assert.ok(calls[1].startsWith("released:"));
});

test("rejects specialists that do not meet department and capability requirements",async()=>{
 const adapter=createDurableWorkforceWorkerAdapter({
  collaborationService:{
   listAgents:async()=>[{agentId:"agent-1",departmentId:"media_communication",capabilities:["editing"]}],
   reserveAgentTask:async()=>{throw new Error("must not reserve");},
   releaseAgentTask:async()=>{}
  },
  workerAdapter:{runPart:async()=>({})}
 });
 await assert.rejects(adapter.runPart({
  planId:"plan-1",workerId:"agent-1",
  part:{partId:"part-1",departmentId:"software_systems",requiredCapabilities:["testing"]}
 }),/different department/);
});
