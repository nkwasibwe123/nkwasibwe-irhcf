"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createPostgresAgentIdentityRepository}=require("./hand-of-god-postgres-agent-identity-repository");

function fakePool(){
 const rows=new Map(),events=[];
 const active=()=>[...rows.values()].filter(row=>!row.revoked_at);
 return {
  rows,events,
  async query(sql,values=[]){
   if(sql.includes("SELECT agent_id FROM hand_of_god_agent_identities")){
    const row=active().find(item=>item.principal_id===values[0]&&new Date(item.expires_at)>new Date(values[1]));
    return {rows:row?[{agent_id:row.agent_id}]:[]};
   }
   if(sql.includes("SELECT mapping_id,principal_id,agent_id")){
    return {rows:active().filter(item=>new Date(item.expires_at)>new Date(values[0]))};
   }
   return {rows:[]};
  },
  async connect(){
   return {
    async query(sql,v=[]){
     if(sql.includes("SELECT id FROM users"))return {rows:v[0]==="2"?[{id:2}]:[]};
     if(sql.includes("SELECT mapping_id FROM hand_of_god_agent_identities")&&sql.includes("principal_id=$1 OR agent_id=$2")){
      return {rows:active().filter(row=>row.principal_id===v[0]||row.agent_id===v[1]).map(row=>({mapping_id:row.mapping_id}))};
     }
     if(sql.includes("SELECT mapping_id FROM hand_of_god_agent_identities WHERE principal_id=$1")){
      return {rows:active().filter(row=>row.principal_id===v[0]).map(row=>({mapping_id:row.mapping_id}))};
     }
     if(sql.includes("UPDATE hand_of_god_agent_identities")){
      const row=rows.get(v[0]);if(row){row.revoked_at=v[1];row.revoked_by=v[2];row.revoked_reason=v[3];}return {rows:[]};
     }
     if(sql.includes("INSERT INTO hand_of_god_agent_identities")){
      const row={mapping_id:v[0],principal_id:v[1],agent_id:v[2],bound_by:v[3],created_at:v[4],expires_at:v[5],revoked_at:null};
      rows.set(v[0],row);return {rows:[row]};
     }
     if(sql.includes("INSERT INTO hand_of_god_agent_identity_events")){events.push(v);return {rows:[]};}
     return {rows:[]};
    },
    release(){}
   };
  }
 };
}

test("owner can bind and revoke an authenticated IRHCF user to one registered agent identity",async()=>{
 const pool=fakePool();
 const repo=createPostgresAgentIdentityRepository(pool,{ownerId:"1"});
 await repo.ensureSchema();
 const expiry=new Date(Date.now()+86400000).toISOString();
 const mapping=await repo.bind({mappingId:"map-1",principalId:"2",agentId:"agent-1",expiresAt:expiry},"1");
 assert.equal(mapping.agent_id,"agent-1");
 assert.equal(await repo.resolveAgentId("2"),"agent-1");
 assert.equal(await repo.revoke("2","1","removed"),1);
 assert.equal(await repo.resolveAgentId("2"),null);
 assert.equal(pool.events.length,2);
});

test("identity binding fails closed for non-owner, unknown users and expired grants",async()=>{
 const repo=createPostgresAgentIdentityRepository(fakePool(),{ownerId:"1"});
 await assert.rejects(repo.bind({mappingId:"m1",principalId:"2",agentId:"a1",expiresAt:new Date(Date.now()+60000).toISOString()},"3"),/Only the authenticated owner/);
 await assert.rejects(repo.bind({mappingId:"m2",principalId:"404",agentId:"a2",expiresAt:new Date(Date.now()+60000).toISOString()},"1"),/principal does not exist/);
 await assert.rejects(repo.bind({mappingId:"m3",principalId:"2",agentId:"a3",expiresAt:new Date(Date.now()-1000).toISOString()},"1"),/expiry must be in the future/);
});

test("one active principal or agent mapping is replaced atomically",async()=>{
 const pool=fakePool(),repo=createPostgresAgentIdentityRepository(pool,{ownerId:"1"});
 const expiry=new Date(Date.now()+86400000).toISOString();
 await repo.bind({mappingId:"m1",principalId:"2",agentId:"agent-a",expiresAt:expiry},"1");
 await repo.bind({mappingId:"m2",principalId:"2",agentId:"agent-b",expiresAt:expiry},"1");
 assert.equal(await repo.resolveAgentId("2"),"agent-b");
 assert.equal(pool.rows.get("m1").revoked_by,"1");
});
