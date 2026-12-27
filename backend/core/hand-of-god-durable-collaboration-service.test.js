"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createDurableCollaborationService}=require("./hand-of-god-durable-collaboration-service");

function fakeRepository(){
 const rows=new Map(),events=[];
 let failNext=false;
 const key=(type,id)=>type+":"+id;
 return {
  rows,events,
  async load(type,id){const row=rows.get(key(type,id));return row?structuredClone(row):null;},
  async saveMany(inputs,actorId){
   if(failNext){failNext=false;throw new Error("simulated transaction failure");}
   const next=[];
   for(const item of inputs){
    const old=rows.get(key(item.aggregateType,item.aggregateId));
    const actual=old?.revision||0;
    if(actual!==item.expectedRevision){const error=new Error("revision conflict");error.code="STATE_REVISION_CONFLICT";throw error;}
    next.push({key:key(item.aggregateType,item.aggregateId),row:{
     aggregateType:item.aggregateType,aggregateId:item.aggregateId,
     revision:actual+1,snapshot:structuredClone(item.snapshot),updatedBy:actorId
    },event:{aggregateType:item.aggregateType,aggregateId:item.aggregateId,revision:actual+1,eventType:item.eventType,actorId}});
   }
   for(const item of next){rows.set(item.key,item.row);events.push(item.event);}
   return next.map(item=>({aggregateType:item.row.aggregateType,aggregateId:item.row.aggregateId,revision:item.row.revision}));
  },
  fail(){failNext=true;}
 };
}
function make(repo,overrides={}){
 return createDurableCollaborationService({
  repository:repo,workforceId:"wf-main",collaborationId:"collab-main",
  ownerActorId:"owner-1",actorIdProvider:()=>"owner-1",
  authorizeActivation:async()=>({allowed:true,grantId:"grant-1"}),
  verifyCompletion:async()=>({verified:true,verifierId:"independent-reviewer",evidenceRef:"evidence://verified"}),
  resolveWorkerAgentId:async principalId=>principalId,
  ...overrides
 });
}

test("durable collaboration service atomically persists and restores workforce plus tasks",async()=>{
 const repo=fakeRepository(),service=make(repo);
 await service.initialize();
 await service.registerAgent({agentId:"engineer-1",roleId:"implementation_engineer"});
 await service.createTask({taskId:"task-1",title:"Build API",description:"Implement the service API",departmentId:"software_systems",capabilities:["software"]});
 await service.assign("task-1","engineer-1");
 await service.transition("task-1","active");
 assert.equal((await service.getStatus()).workforceRevision,5);
 assert.equal((await service.getStatus()).collaborationRevision,5);
 const activationEvent=(await service.getAuditLog()).find(entry=>entry.type==="task_state_changed"&&entry.details.to==="active");
 assert.equal(activationEvent.details.approvalGrantId,"grant-1");
 const restarted=make(repo);
 await restarted.initialize();
 assert.equal((await restarted.getTask("task-1")).state,"active");
 assert.equal((await restarted.listAgents())[0].activeAssignments,1);
 assert.equal((await restarted.getStatus()).assignmentCount,1);
});

test("activation and completion require trusted approval and independent verification",async()=>{
 const repo=fakeRepository();
 const service=make(repo,{authorizeActivation:async()=>({allowed:false}),verifyCompletion:async()=>({verified:false})});
 await service.initialize();
 await service.registerAgent({agentId:"engineer-2",roleId:"implementation_engineer"});
 await service.createTask({taskId:"task-2",title:"Secure API",description:"Implement safely",departmentId:"software_systems",capabilities:["software"]});
 await service.assign("task-2","engineer-2");
 await assert.rejects(service.transition("task-2","active"),/Owner consent/);
 assert.equal((await service.getTask("task-2")).state,"ready");
});

test("failed atomic persistence rolls back both in-memory aggregates",async()=>{
 const repo=fakeRepository(),service=make(repo);
 await service.initialize();
 repo.fail();
 await assert.rejects(service.registerAgent({agentId:"rollback-agent",roleId:"implementation_engineer"}),/simulated transaction failure/);
 assert.equal((await service.listAgents()).length,0);
 assert.equal((await service.getStatus()).workforceRevision,1);
 assert.equal(repo.rows.get("workforce_registry:wf-main").revision,1);
});

test("rejects mismatched workforce and collaboration durable snapshots on startup",async()=>{
 const repo=fakeRepository(),first=make(repo);
 await first.initialize();
 const collaboration=repo.rows.get("collaboration_runtime:collab-main");
 repo.rows.delete("workforce_registry:wf-main");
 await assert.rejects(make(repo).initialize(),/must either both exist or both be absent/);
 assert.ok(collaboration);
});


test("only owner manages assignments and the assigned worker plus independent verifier advance completion",async()=>{
 const repo=fakeRepository();
 let currentActor="owner-1";
 const service=make(repo,{
  actorIdProvider:()=>currentActor,
  verifyCompletion:async({actorId})=>({verified:true,verifierId:actorId,evidenceRef:"evidence://reviewed"})
 });
 await service.initialize();
 await service.registerAgent({agentId:"engineer-3",roleId:"implementation_engineer"});
 await service.createTask({taskId:"task-3",title:"Reviewable task",description:"Complete and review",departmentId:"software_systems",capabilities:["software"]});
 await service.assign("task-3","engineer-3");
 await service.transition("task-3","active");
 currentActor="not-the-assignee";
 await assert.rejects(service.transition("task-3","review"),/assigned worker/);
 currentActor="engineer-3";
 await service.transition("task-3","review");
 currentActor="independent-reviewer";
 await service.transition("task-3","completed");
 assert.equal((await service.getTask("task-3")).state,"completed");
 assert.equal((await service.getStatus()).assignmentCount,0);
});

test("non-owner cannot register specialists or create and assign tasks",async()=>{
 const repo=fakeRepository();
 let currentActor="intruder";
 const service=make(repo,{actorIdProvider:()=>currentActor});
 await service.initialize();
 await assert.rejects(service.registerAgent({agentId:"intruder-agent",roleId:"implementation_engineer"}),/Only the authenticated platform owner/);
 await assert.rejects(service.createTask({taskId:"intruder-task",title:"No",description:"No",departmentId:"software_systems",capabilities:["software"]}),/Only the authenticated platform owner/);
 assert.equal((await service.listAgents()).length,0);
 assert.equal((await service.listTasks()).length,0);
});


test("reconciles a stale service instance after another coordinator commits",async()=>{
 const repo=fakeRepository(),first=make(repo),second=make(repo);
 await first.initialize();
 await second.initialize();
 await second.registerAgent({agentId:"external-agent",roleId:"implementation_engineer"});
 await assert.rejects(first.registerAgent({agentId:"stale-agent",roleId:"implementation_engineer"}),error=>error.code==="STATE_REVISION_CONFLICT");
 const reconciled=await first.getStatus();
 assert.equal(reconciled.workforceRevision,2);
 assert.equal(reconciled.agentCount,1);
 await first.registerAgent({agentId:"next-agent",roleId:"implementation_engineer"});
 assert.equal((await first.getStatus()).workforceRevision,3);
});

test("worker account must have an active owner-bound identity mapping to the assigned agent",async()=>{
 const repo=fakeRepository();
 let currentActor="owner-1";
 const service=make(repo,{
  actorIdProvider:()=>currentActor,
  resolveWorkerAgentId:async principalId=>principalId==="worker-login"?"engineer-4":principalId==="wrong-login"?"other-agent":null
 });
 await service.initialize();
 await service.registerAgent({agentId:"engineer-4",roleId:"implementation_engineer"});
 await service.createTask({taskId:"task-identity",title:"Bound worker task",description:"Use an authenticated identity",departmentId:"software_systems",capabilities:["software"]});
 await service.assign("task-identity","engineer-4");
 await service.transition("task-identity","active");
 currentActor="wrong-login";
 await assert.rejects(service.transition("task-identity","review"),/assigned worker/);
 currentActor="unbound-login";
 await assert.rejects(service.transition("task-identity","review"),/No active worker identity/);
 currentActor="worker-login";
 await service.transition("task-identity","review");
 assert.equal((await service.getTask("task-identity")).state,"review");
});


test("forwards exact execution evidence part and consent grant to independent completion verifier",async()=>{
 const repo=fakeRepository();
 let currentActor="owner-1",received=null;
 const service=make(repo,{
  actorIdProvider:()=>currentActor,
  verifyCompletion:async input=>{
   received=input;
   return {verified:true,verifierId:input.actorId,evidenceRef:input.submittedEvidenceRef};
  }
 });
 await service.initialize();
 await service.registerAgent({agentId:"evidence-worker",roleId:"implementation_engineer"});
 await service.createTask({taskId:"evidence-task",title:"Evidence-bound task",description:"Verify exact part",departmentId:"software_systems",capabilities:["software"]});
 await service.assign("evidence-task","evidence-worker");
 await service.transition("evidence-task","active");
 currentActor="evidence-worker";
 await service.transition("evidence-task","review");
 currentActor="reviewer-22";
 await service.transition("evidence-task","completed",{
  evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174011",
  partId:"part-exact-7",grantId:"grant-exact-9"
 });
 assert.equal(received.taskId,"evidence-task");
 assert.equal(received.submittedEvidencePartId,"part-exact-7");
 assert.equal(received.submittedEvidenceGrantId,"grant-exact-9");
 assert.equal(received.submittedEvidenceRef,"sandbox-runner:123e4567-e89b-12d3-a456-426614174011");
});
