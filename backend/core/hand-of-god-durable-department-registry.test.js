"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createDurableDepartmentRegistry}=require("./hand-of-god-durable-department-registry");

function repository(){
 const rows=new Map();
 return {
  async load(type,id){const row=rows.get(type+":"+id);return row?structuredClone(row):null;},
  async save(input,actorId){
   const key=input.aggregateType+":"+input.aggregateId;
   const old=rows.get(key),revision=old?.revision||0;
   if(revision!==input.expectedRevision){const error=new Error("revision conflict");error.code="STATE_REVISION_CONFLICT";throw error;}
   const row={aggregateType:input.aggregateType,aggregateId:input.aggregateId,revision:revision+1,snapshot:structuredClone(input.snapshot)};
   rows.set(key,row);return {...row,updatedBy:actorId};
  }
 };
}
function options(repo){return {repository:repo,aggregateId:"departments-main",actorIdProvider:()=>"owner-1"};}

test("durable department registry persists proposals and restores them after restart",async()=>{
 const repo=repository(),first=createDurableDepartmentRegistry(options(repo));
 await first.initialize();
 await first.createProposal({id:"p-durable",title:"Research platform",description:"Build a secure research platform",capabilities:["software","research"],requestedBy:"owner-1"});
 await first.transition("p-durable","queued");
 await first.transition("p-durable","in_progress",{approved:true});
 assert.equal(first.getStatus().revision,3);
 const restarted=createDurableDepartmentRegistry(options(repo));
 await restarted.initialize();
 const proposal=await restarted.getProposal("p-durable");
 assert.equal(proposal.state,"in_progress");
 assert.equal(proposal.executionAllowed,false);
 assert.equal((await restarted.getAuditLog()).length,3);
 await restarted.transition("p-durable","waiting_approval");
 assert.equal(restarted.getStatus().revision,4);
});

test("durable department registry binds proposal requester and transition actor to authenticated identity",async()=>{
 const repo=repository(),registry=createDurableDepartmentRegistry(options(repo));
 await registry.initialize();
 await assert.rejects(registry.createProposal({
  id:"spoof",title:"Spoof",description:"Try another requester",capabilities:["education"],requestedBy:"client-supplied"
 }),/authenticated actor/);
 assert.equal(registry.getStatus().revision,0);
 await registry.createProposal({id:"p",title:"Proposal",description:"A proposal",capabilities:["education"],requestedBy:"owner-1"});
 assert.equal(registry.restoreState,undefined);
});
