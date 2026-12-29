"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createTaskExecutionCoordinator}=require("./hand-of-god-task-execution-coordinator");

test("executes a task only through exact consent, durable evidence and independent verifier policy",async()=>{
 const calls=[];
 let claimed=false,state="planned",partState="ready";
 const runtime={
  getSnapshot:()=>({state,parts:partState==="ready"?[{partId:"part-1",state:"ready",departmentId:"software_systems",requiredCapabilities:["testing"]}]:[]}),
  claimReady:(_planId,workerId)=>{if(claimed)return[];claimed=true;partState="running";return[{partId:"part-1",title:"Test",instruction:"Run trusted test",departmentId:"software_systems",requiredCapabilities:["testing"]}];},
  submitResult:(_planId,partId,workerId,_output,evidenceRef)=>calls.push({submitted:{partId,workerId,evidenceRef}}),
  verifyResult:(_planId,_partId,verifierId,accepted)=>{assert.equal(accepted,true);calls.push({verifiedBy:verifierId});state="review";partState="accepted";},
  merge:(_planId,actorId)=>({merged:true,actorId}),
  cancel:()=>{state="cancelled";}
 };
 const coordinator=createTaskExecutionCoordinator({
  runtime,
  consentRepository:{authorize:async input=>{calls.push({consent:input});return{allowed:true,grantId:input.grantId};}},
  workerAdapter:{runPart:async input=>{calls.push({workerTaskId:input.taskId});return{output:{passed:true},evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174000",grantId:input.authorization.grantId};}},
  evidenceRepository:{verifyTaskEvidence:async input=>{calls.push({evidenceTaskId:input.taskId,evidencePartId:input.partId,evidenceRef:input.evidenceRef,grantId:input.grantId});assert.equal(await input.isIndependentVerifier({verifierId:input.verifierId,assigneeId:input.assigneeId,taskCreatorId:input.taskCreatorId}),true);return{verified:true,verifierId:input.verifierId};}},
  verifierRegistry:{isAuthorizedVerifier:async input=>{calls.push({registry:input});return input.verifierId==="42"&&input.assigneeId==="agent-1"&&input.taskCreatorId==="7";}},
  grantIdForPart:()=> "grant-1",
  workerForPart:async()=> "agent-1",
  getOwnerActorId:async()=>"7",
  getVerifierPrincipalId:async()=>"42",
  getTaskCreatorPrincipalId:async taskId=>{assert.equal(taskId,"task-9");return"7";},
  reviewSandboxResult:async input=>{calls.push({reviewedTaskId:input.taskId,reviewedPartId:input.part.partId});return{accepted:true,reason:"Tests and outputs inspected"};}
 });
 const result=await coordinator.runPlan("plan-1",["agent-1"],"task-9");
 assert.equal(result.merged,true);
 assert.equal(result.actorId,"7");
 assert.ok(calls.some(x=>x.workerTaskId==="task-9"));
 assert.ok(calls.some(x=>x.evidenceTaskId==="task-9"&&x.evidencePartId==="part-1"&&x.grantId==="grant-1"));
 assert.ok(calls.some(x=>x.registry?.verifierId==="42"));
 assert.ok(calls.some(x=>x.reviewedTaskId==="task-9"&&x.reviewedPartId==="part-1"));
});

test("fails closed without an authenticated independent verifier identity",async()=>{
 let claimed=false,partState="ready";
 const runtime={
  getSnapshot:()=>({state:"planned",parts:partState==="ready"?[{partId:"p",state:"ready",departmentId:"software_systems",requiredCapabilities:["testing"]}]:[]}),
  claimReady:()=>claimed?[]:(claimed=true,partState="running",[{partId:"p",title:"Test",instruction:"Do test",departmentId:"software_systems",requiredCapabilities:["testing"]}]),
  submitResult:()=>{},
  verifyResult:()=>{},
  merge:()=>({merged:true}),
  cancel:()=>{}
 };
 const coordinator=createTaskExecutionCoordinator({
  runtime,consentRepository:{authorize:async input=>({allowed:true,grantId:input.grantId})},
  workerAdapter:{runPart:async input=>({output:{ok:true},evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174000",grantId:input.authorization.grantId})},
  evidenceRepository:{verifyTaskEvidence:async()=>({verified:true,verifierId:"42"})},
  verifierRegistry:{isAuthorizedVerifier:async()=>true},
  grantIdForPart:()=>"grant-1",workerForPart:async()=>"agent-1",getOwnerActorId:async()=>"7",
  getVerifierPrincipalId:async()=>null,getTaskCreatorPrincipalId:async()=>"7",
  reviewSandboxResult:async()=>({accepted:true})
 });
 await assert.rejects(coordinator.runPlan("plan-1",["agent-1"],"task-9"),/authenticated independent verifier/);
});


test("rejects a part when the independent quality reviewer declines its output",async()=>{
 let claimed=false,state="planned",reviewed=false,partState="ready";
 const runtime={
  getSnapshot:()=>({state,parts:partState==="ready"?[{partId:"reject-part",state:"ready",departmentId:"software_systems",requiredCapabilities:["testing"]}]:[]}),
  claimReady:()=>claimed?[]:(claimed=true,partState="running",[{partId:"reject-part",title:"Review me",instruction:"Run checks",departmentId:"software_systems",requiredCapabilities:["testing"]}]),
  submitResult:()=>{},
  verifyResult:(_p,_part,_reviewer,accepted)=>{assert.equal(accepted,false);state="review";partState="rejected";},
  merge:()=>{throw new Error("rejected work must never merge");},
  cancel:()=>{state="cancelled";}
 };
 const coordinator=createTaskExecutionCoordinator({
  runtime,consentRepository:{authorize:async input=>({allowed:true,grantId:input.grantId})},
  workerAdapter:{runPart:async input=>({output:{stdout:"bad"},evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174001",grantId:input.authorization.grantId})},
  evidenceRepository:{verifyTaskEvidence:async input=>({verified:true,verifierId:input.verifierId})},
  verifierRegistry:{isAuthorizedVerifier:async()=>true},
  grantIdForPart:()=>"grant-reject",workerForPart:async()=>"agent-reject",getOwnerActorId:async()=>"7",
  getVerifierPrincipalId:async()=>"42",getTaskCreatorPrincipalId:async()=>"7",
  reviewSandboxResult:async()=>{reviewed=true;return{accepted:false,reason:"Required tests failed"};}
 });
 await assert.rejects(coordinator.runPlan("plan-reject",["agent-reject"],"task-reject"),/Independent review rejected part/);
 assert.equal(reviewed,true);
 assert.equal(state,"cancelled");
});


test("awaits durable runtime mutations before merge and passes specialist wave assignments",async()=>{
 const calls=[];
 let state="planned",partState="ready";
 const runtime={
  getSnapshot:async()=>({state,parts:partState==="ready"?[{partId:"async-part",state:"ready",departmentId:"software_systems",requiredCapabilities:["software"]}]:[]}),
  claimReady:async(_planId,workerId)=>{calls.push("claim:"+workerId);partState="running";return[{partId:"async-part",title:"Async",instruction:"Build safely",departmentId:"software_systems",requiredCapabilities:["software"]}];},
  submitResult:async()=>{calls.push("submit");},
  verifyResult:async()=>{calls.push("verify");partState="accepted";state="review";},
  merge:async(_planId,actorId)=>{calls.push("merge:"+actorId);state="completed";return{merged:true};},
  cancel:async()=>{state="cancelled";}
 };
 const coordinator=createTaskExecutionCoordinator({
  runtime,
  consentRepository:{authorize:async input=>{calls.push("consent");return{allowed:true,grantId:input.grantId};}},
  workerAdapter:{runPart:async input=>{calls.push("worker");return{output:{ok:true},evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174099",grantId:input.authorization.grantId};}},
  evidenceRepository:{verifyTaskEvidence:async input=>{calls.push("evidence");return{verified:true,verifierId:input.verifierId};}},
  verifierRegistry:{isAuthorizedVerifier:async()=>true},
  grantIdForPart:async()=>"grant-async",
  workerForPart:async(part,workerIds,_planId,assignments)=>{calls.push("resolve");assert.deepEqual(assignments,[]);return workerIds[0];},
  getOwnerActorId:async()=>"7",
  getVerifierPrincipalId:async()=>"42",
  getTaskCreatorPrincipalId:async()=>"7",
  reviewSandboxResult:async()=>{calls.push("review");return{accepted:true,reason:"accepted"};}
 });
 const result=await coordinator.runPlan("plan-async",["agent-async"],"task-async");
 assert.equal(result.merged,true);
 assert.deepEqual(calls,["resolve","claim:agent-async","consent","worker","submit","evidence","review","verify","merge:7"]);
});
