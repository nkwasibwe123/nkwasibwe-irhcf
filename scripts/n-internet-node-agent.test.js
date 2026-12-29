"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {createNInternetNodeAgent,normalizeConfig}=require("./n-internet-node-agent");

const nodeId="123e4567-e89b-42d3-a456-426614174000";
const nodeToken=Buffer.alloc(32,5).toString("base64url");
const env={
 N_INTERNET_NODE_ID:nodeId,
 N_INTERNET_NODE_TOKEN:nodeToken
};

test("validates node identity, token and approved HTTPS API origin",()=>{
 const config=normalizeConfig(env);
 assert.equal(config.nodeId,nodeId);
 assert.equal(config.apiBase,"https://nkwasibwe-irhcf.onrender.com");
 assert.equal(config.intervalMs,30000);
 assert.throws(()=>normalizeConfig({...env,N_INTERNET_NODE_ID:"invalid"}),/valid UUID/);
 assert.throws(()=>normalizeConfig({...env,N_INTERNET_NODE_TOKEN:"short"}),/valid node heartbeat credential/);
 assert.throws(()=>normalizeConfig({...env,N_INTERNET_API_BASE:"http://nkwasibwe-irhcf.onrender.com"}),/HTTPS/);
 assert.throws(()=>normalizeConfig({...env,N_INTERNET_API_BASE:"https://attacker.example"}),/approved API host/);
 assert.throws(()=>normalizeConfig({...env,N_INTERNET_API_BASE:"https://nkwasibwe-irhcf.onrender.com/path"}),/approved API host/);
});

test("sends authenticated heartbeat and returns only safe liveness metadata",async()=>{
 let request=null;
 const agent=createNInternetNodeAgent({
  env,
  now:()=>new Date("2026-12-29T12:00:00.000Z"),
  fetchImpl:async(url,options)=>{
   request={url,options};
   return{ok:true,status:200,json:async()=>({success:true,nodeId,lastSeenAt:"2026-12-29T12:00:00.000Z",networkForwardingActive:false})};
  }
 });
 const result=await agent.heartbeat();
 assert.equal(result.success,true);
 assert.equal(result.nodeId,nodeId);
 assert.equal(result.networkForwardingActive,false);
 assert.equal(request.options.method,"POST");
 assert.equal(request.options.headers.Authorization,"Bearer "+nodeToken);
 assert.match(request.url,/\/api\/n-internet\/nodes\//);
 assert.equal(JSON.stringify(result).includes(nodeToken),false);
 assert.equal(agent.getStatus().failures,0);
});

test("records safe failure status without exposing node credentials",async()=>{
 const agent=createNInternetNodeAgent({
  env,
  fetchImpl:async()=>({ok:false,status:401,json:async()=>({error:"secret-bearing body"})})
 });
 await assert.rejects(agent.heartbeat(),/HTTP 401/);
 const status=agent.getStatus();
 assert.equal(status.failures,1);
 assert.equal(status.lastError,"Heartbeat endpoint returned HTTP 401");
 assert.equal(JSON.stringify(status).includes(nodeToken),false);
 assert.equal(JSON.stringify(status).includes("secret-bearing body"),false);
});

test("runs one heartbeat at a time and stops its scheduled loop",async()=>{
 const scheduled=[];
 const cancelled=[];
 const agent=createNInternetNodeAgent({
  env,
  fetchImpl:async()=>({ok:true,status:200,json:async()=>({success:true,nodeId})}),
  setTimeout:(fn,delay)=>{const item={fn,delay};scheduled.push(item);return item;},
  clearTimeout:item=>{cancelled.push(item);const index=scheduled.indexOf(item);if(index>=0)scheduled.splice(index,1);}
 });
 assert.equal(agent.start(),true);
 assert.equal(agent.start(),false);
 assert.equal(scheduled[0].delay,0);
 const first=scheduled.shift();
 await first.fn();
 assert.equal(scheduled[0].delay,30000);
 assert.equal(agent.getStatus().running,true);
 agent.stop();
 assert.equal(agent.getStatus().running,false);
 assert.equal(cancelled.length,1);
});
