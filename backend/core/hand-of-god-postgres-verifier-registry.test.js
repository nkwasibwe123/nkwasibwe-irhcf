"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createPostgresVerifierRegistry}=require("./hand-of-god-postgres-verifier-registry");
function fakePool(){
 const rows=new Map(),events=[];
 return {rows,events,
  async query(sql,v=[]){
   if(sql.includes("SELECT 1 FROM hand_of_god_verifiers")){
    const row=rows.get(v[0]);return {rows:row&&!row.revoked_at&&new Date(row.expires_at)>new Date(v[1])?[{}]:[]};
   }
   if(sql.includes("SELECT principal_id,added_by,added_at,expires_at")){
    return {rows:[...rows.values()].filter(x=>!x.revoked_at&&new Date(x.expires_at)>new Date(v[0]))};
   }
   return {rows:[]};
  },
  async connect(){return {async query(sql,v=[]){
   if(sql.includes("SELECT id FROM users"))return {rows:v[0]==="2"?[{id:2}]:[]};
   if(sql.includes("INSERT INTO hand_of_god_verifiers")){
    rows.set(v[0],{principal_id:v[0],added_by:v[1],added_at:v[2],expires_at:v[3],revoked_at:null});return {rows:[]};
   }
   if(sql.includes("UPDATE hand_of_god_verifiers")){
    const row=rows.get(v[0]);if(row&&!row.revoked_at){row.revoked_at=v[1];row.revoked_by=v[2];return {rows:[{principal_id:v[0]}]};}return {rows:[]};
   }
   if(sql.includes("INSERT INTO hand_of_god_verifier_events"))events.push(v);
   return {rows:[]};
  },release(){}};}
 };
}
test("owner can register, list and revoke a distinct authenticated verifier",async()=>{
 const pool=fakePool(),registry=createPostgresVerifierRegistry(pool,{ownerId:"1"});
 await registry.ensureSchema();
 const record=await registry.add("2","1");
 assert.equal(record.principalId,"2");
 assert.equal((await registry.listActive()).length,1);
 assert.equal(await registry.isAuthorizedVerifier({verifierId:"2",assigneeId:"agent-1",taskCreatorId:"1"}),true);
 assert.equal(await registry.revoke("2","1"),true);
 assert.equal(await registry.isAuthorizedVerifier({verifierId:"2",assigneeId:"agent-1"}),false);
 assert.equal(pool.events.length,2);
});
test("verifier registry rejects owner self-review, non-owner changes and creator/assignee review",async()=>{
 const registry=createPostgresVerifierRegistry(fakePool(),{ownerId:"1"});
 await assert.rejects(registry.add("2","3"),/Only the authenticated owner/);
 await assert.rejects(registry.add("404","1"),/does not exist/);
 await registry.add("2","1");
 assert.equal(await registry.isAuthorizedVerifier({verifierId:"2",assigneeId:"agent-1",taskCreatorId:"2"}),false);
 assert.equal(await registry.isAuthorizedVerifier({verifierId:"2",assigneeId:"2",taskCreatorId:"1"}),false);
 await assert.rejects(registry.add("1","1"),/not eligible/);
});
