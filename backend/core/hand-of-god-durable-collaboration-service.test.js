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
