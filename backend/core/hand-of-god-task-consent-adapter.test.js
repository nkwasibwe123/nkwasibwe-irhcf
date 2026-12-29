"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createTaskActivationConsentAdapter}=require("./hand-of-god-task-consent-adapter");

function grant(overrides={}) {
 return {
  grant_id:"grant-1",requester_id:"agent-1",resource:"hand_of_god_task",
  actions:["run_authorized_test"],scopes:["selected_project"],target_ids:["task-1"],
  state:"active",expires_at:"2026-12-28T00:00:00.000Z",...overrides
 };
}
test("activation adapter authorizes only a live grant bound to actor, resource, action and exact task",async()=>{
 const calls=[];
 const adapter=createTaskActivationConsentAdapter({consentRepository:{
  async listGrants(){return [grant()];},
  async authorize(input){calls.push(input);return {allowed:true,grantId:input.grantId,expiresAt:"2026-12-28T00:00:00.000Z"};}
 }});
 assert.equal((await adapter({actorId:"agent-1",taskId:"task-1"})).allowed,true);
 assert.deepEqual(calls[0],{grantId:"grant-1",requesterId:"agent-1",resource:"hand_of_god_task",action:"run_authorized_test",scope:"selected_project",targetId:"task-1"});
});

test("activation adapter denies wrong actor, wrong task, revoked grants and failed database decisions",async()=>{
 let calls=0;
 const adapter=createTaskActivationConsentAdapter({consentRepository:{
  async listGrants(){return [
   grant({requester_id:"someone-else"}),
   grant({grant_id:"wrong-target",target_ids:["other-task"]}),
   grant({grant_id:"revoked",state:"revoked"})
  ];},
  async authorize(){calls++;return {allowed:false,reason:"expired"};}
 }});
 assert.deepEqual(await adapter({actorId:"agent-1",taskId:"task-1"}),{allowed:false,reason:"no_active_exact_task_consent"});
 assert.equal(calls,0);
});

test("activation adapter fails closed when exact matching grant is expired at authorization time",async()=>{
 const adapter=createTaskActivationConsentAdapter({consentRepository:{
  async listGrants(){return [grant()];},
  async authorize(){return {allowed:false,reason:"grant_expired"};}
 }});
 assert.equal((await adapter({actorId:"agent-1",taskId:"task-1"})).allowed,false);
});

test("activation adapter rejects grants that do not include the required selected-project scope",async()=>{\n const calls=[];\n const adapter=createTaskActivationConsentAdapter({consentRepository:{\n  async listGrants(){return [grant({scopes:["selected_device"]})];},\n  async authorize(input){calls.push(input);return {allowed:true,grantId:input.grantId};}\n }});\n assert.deepEqual(await adapter({actorId:"agent-1",taskId:"task-1"}),{allowed:false,reason:"no_active_exact_task_consent"});\n assert.equal(calls.length,0);\n});\n