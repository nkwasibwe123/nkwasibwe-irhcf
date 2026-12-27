"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const express=require("express");
const {createSovereignRouter}=require("./sovereign-routes");
async function withServer(app,callback){
  const server=app.listen(0,"127.0.0.1");
  try{await new Promise(resolve=>server.once("listening",resolve));await callback("http://127.0.0.1:"+server.address().port);}
  finally{await new Promise(resolve=>server.close(resolve));}
}
test("sovereign status is authenticated and reports real blocked capabilities",async()=>{
  const app=express();
  let statusUserId=null;
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    authenticateToken:(req,_res,next)=>{req.user={id:7};next();},
    statusProvider:async userId=>{statusUserId=userId;return {autonomy:{zeroCostMode:true,monthlyBudgetRwf:0,localModelReady:false,sandboxReady:false,sandboxZeroCostVerified:false,lifecycleReady:true,buildWorkerEnabled:false},externalSystems:{connectedPlatforms:["github"]}};}
  }));
  await withServer(app,async base=>{
    const response=await fetch(base+"/api/sovereign/status");
    assert.equal(response.status,200);
    const body=await response.json();
    assert.equal(body.capabilities.autonomy.ready,false);
    assert.ok(body.capabilities.autonomy.blockers.includes("LOCAL_MODEL_NOT_READY"));
    assert.equal(body.capabilities.externalSystems.bypassAvailable,false);
    assert.equal(body.capabilities.externalSystems.status,"CONNECTED");
    assert.equal(statusUserId,7);
  });
});
test("sovereign status fails closed when status provider fails",async()=>{
  const app=express();
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    authenticateToken:(req,_res,next)=>{req.user={id:7};next();},
    statusProvider:async()=>{throw new Error("private diagnostic");}
  }));
  await withServer(app,async base=>{
    const response=await fetch(base+"/api/sovereign/status");
    assert.equal(response.status,503);
    const body=await response.json();
    assert.equal(body.code,"SOVEREIGN_STATUS_UNAVAILABLE");
    assert.equal(JSON.stringify(body).includes("private diagnostic"),false);
  });
});

test("private mesh node enrollment routes are owner-authenticated and scoped",async()=>{
  const calls=[];
  const pool={query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})};
  const meshStore={
    async createNodeChallenge(_pool,args){calls.push(["challenge",args]);return {challengeId:"123e4567-e89b-12d3-a456-426614174000",message:"sign-this",expiresAt:"2026-12-27T09:00:00.000Z"};},
    async enrollNode(_pool,args){calls.push(["enroll",args]);return {nodeId:"a".repeat(64),status:"active",scopes:["health_read"]};},
    async listOwnedNodes(_pool,owner){calls.push(["list",owner]);return [{nodeId:"a".repeat(64),status:"active"}];},
    async revokeOwnedNode(_pool,args){calls.push(["revoke",args]);return {nodeId:args.nodeId,status:"revoked"};}
  };
  const app=express();
  app.use(express.json());
  app.use("/api/sovereign",createSovereignRouter({
    pool,meshStore,
    authenticateToken:(req,_res,next)=>{req.user={id:42};next();},
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    let response=await fetch(base+"/api/sovereign/nodes/challenge",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({nodeLabel:"Android owner node"})});
    assert.equal(response.status,201);
    assert.equal(calls[0][1].ownerUserId,42);
    response=await fetch(base+"/api/sovereign/nodes/enroll",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({challengeId:"123e4567-e89b-12d3-a456-426614174000",publicKeyPem:"pem",signature:"sig"})});
    assert.equal(response.status,201);
    assert.equal(calls[1][1].ownerUserId,42);
    response=await fetch(base+"/api/sovereign/nodes");
    assert.equal(response.status,200);
    assert.equal((await response.json()).nodes.length,1);
    response=await fetch(base+"/api/sovereign/nodes/"+("a".repeat(64))+"/revoke",{method:"POST"});
    assert.equal(response.status,200);
    assert.equal(calls[3][1].ownerUserId,42);
  });
});
test("private mesh enrollment rejects malformed IDs and missing labels before storage",async()=>{
  let called=false;
  const app=express();
  app.use(express.json());
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    meshStore:{async createNodeChallenge(){called=true;}},
    authenticateToken:(req,_res,next)=>{req.user={id:42};next();},
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    let response=await fetch(base+"/api/sovereign/nodes/challenge",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({nodeLabel:""})});
    assert.equal(response.status,400);
    response=await fetch(base+"/api/sovereign/nodes/enroll",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({challengeId:"bad",publicKeyPem:"pem",signature:"sig"})});
    assert.equal(response.status,400);
    assert.equal(called,false);
  });
});

test("security alerts are visible and manageable only by configured security administrators",async()=>{
  const calls=[];
  const app=express();
  app.use(express.json());
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    securityAdminUserIds:[42],
    securityMonitor:{
      async listAlerts(limit){calls.push(["list",limit]);return [{id:9,alert_code:"POSSIBLE_BRUTE_FORCE",severity:"high",status:"open"}];},
      async updateAlertStatus(id,status){calls.push(["update",id,status]);return {id,alert_code:"POSSIBLE_BRUTE_FORCE",severity:"high",status};}
    },
    authenticateToken:(req,_res,next)=>{req.user={id:Number(req.headers["x-test-user"]||7)};next();},
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    let response=await fetch(base+"/api/sovereign/security/alerts");
    assert.equal(response.status,403);
    response=await fetch(base+"/api/sovereign/security/alerts",{headers:{"x-test-user":"42"}});
    assert.equal(response.status,200);
    assert.equal((await response.json()).alerts[0].id,9);
    response=await fetch(base+"/api/sovereign/security/alerts/9",{method:"PATCH",headers:{"content-type":"application/json","x-test-user":"42"},body:JSON.stringify({status:"acknowledged"})});
    assert.equal(response.status,200);
    assert.deepEqual(calls,[["list",undefined],["update",9,"acknowledged"]]);
  });
});
test("security alert review is unavailable without a configured monitor",async()=>{
  const app=express();
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    securityAdminUserIds:[42],
    authenticateToken:(req,_res,next)=>{req.user={id:42};next();},
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    const response=await fetch(base+"/api/sovereign/security/alerts");
    assert.equal(response.status,503);
  });
});

test("connected provider routes never return tokens and require explicit approval for high-risk actions",async()=>{
  const calls=[];
  const controlService={
    async listConnections(userId){calls.push(["list",userId]);return [{id:1,platform:"github",display_name:"owner",scopes:["repo:read"],status:"active"}];},
    async connectAccount(args){calls.push(["connect",args]);return {id:1,platform:args.platform,display_name:"owner",scopes:args.scopes,status:"active"};},
    async revokeConnection(userId,platform){calls.push(["revoke",userId,platform]);return {id:1,platform,status:"revoked"};},
    async listResources(args){calls.push(["resources",args]);return [{fullName:"owner/repo"}];},
    async executeAction(args){calls.push(["action",args]);if(!args.approved){const e=new Error("approval");e.code="ACCOUNT_APPROVAL_REQUIRED";e.approval={risk:"high",operation:"publish"};throw e;}return {duplicate:false,result:{number:8}};}
  };
  const app=express();
  app.use(express.json());
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    controlService,
    authenticateToken:(req,_res,next)=>{req.user={id:42};next();},
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    let response=await fetch(base+"/api/sovereign/connections");
    assert.equal(response.status,200);
    assert.equal(JSON.stringify(await response.json()).includes("token"),false);
    response=await fetch(base+"/api/sovereign/connections/github",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:"ghp-secret-token",scopes:["repo:read"]})});
    assert.equal(response.status,201);
    assert.equal(calls[1][1].userId,42);
    assert.equal(calls[1][1].token,"ghp-secret-token");
    response=await fetch(base+"/api/sovereign/connections/github/resources");
    assert.equal(response.status,200);
    response=await fetch(base+"/api/sovereign/connections/github/actions",{method:"POST",headers:{"content-type":"application/json","Idempotency-Key":"route-action-key-001"},body:JSON.stringify({operation:"create_pull_request",scope:"pull_request:write",input:{owner:"owner",repo:"repo"}})});
    assert.equal(response.status,428);
    assert.equal((await response.json()).approval.risk,"high");
    response=await fetch(base+"/api/sovereign/connections/github/actions",{method:"POST",headers:{"content-type":"application/json","Idempotency-Key":"route-action-key-001"},body:JSON.stringify({operation:"create_pull_request",scope:"pull_request:write",input:{owner:"owner",repo:"repo"},approved:true})});
    assert.equal(response.status,200);
    response=await fetch(base+"/api/sovereign/connections/github",{method:"DELETE"});
    assert.equal(response.status,200);
  });
});

test("private mesh heartbeat is authenticated by node proof, not a user bearer session",async()=>{
  const calls=[];
  const app=express();
  app.use(express.json());
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    meshStore:{
      async recordNodeHeartbeat(_pool,args){calls.push(args);return {nodeId:args.nodeId,lastSeenAt:args.timestamp};}
    },
    authenticateToken:(_req,_res,next)=>next(),
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    const nodeId="c".repeat(64),body={timestamp:"2026-12-27T08:00:00.000Z",nonce:"a".repeat(32),signature:"b".repeat(88)};
    const response=await fetch(base+"/api/sovereign/nodes/"+nodeId+"/heartbeat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    assert.equal(response.status,200);
    assert.equal(calls[0].nodeId,nodeId);
    assert.equal(calls[0].nonce,body.nonce);
  });
});
test("private mesh heartbeat returns a safe authentication failure for invalid node signatures",async()=>{
  const app=express();
  app.use(express.json());
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    meshStore:{async recordNodeHeartbeat(){const e=new Error("signature invalid");e.code="MESH_HEARTBEAT_SIGNATURE_INVALID";throw e;}},
    authenticateToken:(_req,_res,next)=>next(),
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    const response=await fetch(base+"/api/sovereign/nodes/"+("d".repeat(64))+"/heartbeat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({timestamp:new Date().toISOString(),nonce:"a".repeat(32),signature:"b".repeat(88)})});
    assert.equal(response.status,401);
    assert.equal((await response.json()).code,"MESH_HEARTBEAT_SIGNATURE_INVALID");
  });
});

test("unauthorized external resource control is recorded as a defensive security signal",async()=>{
  const signals=[];
  const app=express();
  app.use(express.json());
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    securityMonitor:{recordPermissionDenied:async signal=>signals.push(signal)},
    controlService:{executeAction:async()=>{const error=new Error("denied");error.code="RESOURCE_OWNERSHIP_NOT_VERIFIED";throw error;}},
    authenticateToken:(req,_res,next)=>{req.user={id:99};next();},
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    const response=await fetch(base+"/api/sovereign/connections/github/actions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({operation:"create_branch",scope:"repo:write",input:{owner:"other",repo:"repo"}})});
    assert.equal(response.status,403);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(signals.length,1);
    assert.equal(signals[0].actor,99);
    assert.match(signals[0].action,/create_branch/);
  });
});
test("replayed node heartbeat proofs are sent to the integrity monitor",async()=>{
  const signals=[];
  const app=express();
  app.use(express.json());
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    securityMonitor:{recordIntegrityFailure:async signal=>signals.push(signal)},
    meshStore:{async recordNodeHeartbeat(){const error=new Error("replay");error.code="MESH_HEARTBEAT_REPLAY";throw error;}},
    authenticateToken:(_req,_res,next)=>next(),
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    const response=await fetch(base+"/api/sovereign/nodes/"+("e".repeat(64))+"/heartbeat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({timestamp:new Date().toISOString(),nonce:"a".repeat(32),signature:"b".repeat(88)})});
    assert.equal(response.status,409);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(signals.length,1);
    assert.equal(signals[0].component,"mesh_heartbeat");
  });
});

test("department registry is authenticated and exposes bounded departments and verified competition requirements",async()=>{
  const app=express();
  app.use("/api/sovereign",createSovereignRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>({query:async()=>({rows:[]}),release(){}})},
    authenticateToken:(req,_res,next)=>{req.user={id:7};next();},
    statusProvider:async()=>({})
  }));
  await withServer(app,async base=>{
    const response=await fetch(base+"/api/sovereign/departments");
    assert.equal(response.status,200);
    const body=await response.json();
    assert.equal(body.departments.length,14);
    assert.equal(body.competition.status,"NOT_YET_RUN");
    assert.match(body.competition.requires,/independently verified evidence/);
    assert.ok(body.departments.every(item=>item.roles.length>0));
  });
});
