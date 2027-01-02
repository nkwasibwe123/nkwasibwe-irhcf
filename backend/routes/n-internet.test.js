"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { getNInternetStatus, configuredTransport, inspectGatewayUrl, inspectDnsResolver, inspectCacheDirectory } = require("./n-internet");

test("N-Internet defaults to safe, disabled and unverified state", () => {
  const status = getNInternetStatus({ env: {}, now: () => new Date("2026-12-29T10:00:00.000Z") });
  assert.equal(status.overallState, "foundation_only");
  assert.equal(status.networkForwardingActive, false);
  assert.equal(status.transports.wireguard.enabled, false);
  assert.equal(status.transports.wireguard.verified, false);
  assert.equal(status.phoneOffExecution.state, "not_verified");
  assert.equal(status.publicInternetGateway.configured, false);
});

test("configuration flags never claim a transport is verified", () => {
  assert.equal(configuredTransport("wireguard", { N_INTERNET_WIREGUARD_ENABLED: "true" }), true);
  const status = getNInternetStatus({ env: { N_INTERNET_WIREGUARD_ENABLED: "true" } });
  assert.equal(status.transports.wireguard.state, "configured_unverified");
  assert.equal(status.transports.wireguard.verified, false);
  assert.equal(status.networkForwardingActive, false);
});

test("unknown or unsafe flag values remain disabled", () => {
  assert.equal(configuredTransport("mesh", { N_INTERNET_MESH_ENABLED: "perhaps" }), false);
  assert.equal(configuredTransport("unknown", { N_INTERNET_MESH_ENABLED: "true" }), false);
});

test("optional service configuration is reported without exposing values", () => {
  const status = getNInternetStatus({
    env: {
      N_INTERNET_GATEWAY_URL: "https://example.invalid",
      N_INTERNET_DNS_RESOLVER: "10.0.0.1",
      N_INTERNET_CACHE_DIR: "/var/cache/n-internet"
    }
  });
  assert.equal(status.publicInternetGateway.configured, true);
  assert.equal(status.privateDns.configured, true);
  assert.equal(status.edgeCache.configured, true);
  assert.equal(JSON.stringify(status).includes("example.invalid"), false);
});

test("worker supervisor health is exposed without claiming phone-off autonomy", () => {
  const status = getNInternetStatus({
    env: {},
    workerSupervisorState: {
      running: true,
      lastCheckAt: "2026-12-29T10:30:00.000Z",
      workers: [
        {
          name: "task-engine",
          failures: 0,
          restarts: 1,
          lastStartedAt: "2026-12-29T10:00:00.000Z",
          workerState: { running: true }
        }
      ]
    }
  });
  assert.equal(status.processWorkers.supervisorRunning, true);
  assert.equal(status.processWorkers.workers[0].name, "task-engine");
  assert.equal(status.processWorkers.workers[0].running, true);
  assert.equal(status.phoneOffExecution.independentlyVerified, false);
  assert.equal(status.phoneOffExecution.state, "not_verified");
});

test("gateway, DNS and cache configuration are syntactically validated without network access",()=>{
  assert.deepEqual(inspectGatewayUrl("https://gateway.example"),{configured:true,valid:true});
  assert.deepEqual(inspectGatewayUrl("http://gateway.example"),{configured:true,valid:false});
  assert.deepEqual(inspectGatewayUrl("https://user:password@gateway.example"),{configured:true,valid:false});
  assert.deepEqual(inspectGatewayUrl("https://gateway.example/path?token=secret"),{configured:true,valid:false});
  assert.deepEqual(inspectDnsResolver("10.0.0.1"),{configured:true,valid:true});
  assert.deepEqual(inspectDnsResolver("[2001:4860:4860::8888]:853"),{configured:true,valid:true});
  assert.deepEqual(inspectDnsResolver("resolver.example:853"),{configured:true,valid:true});
  assert.deepEqual(inspectDnsResolver("resolver.example/path"),{configured:true,valid:false});
  assert.deepEqual(inspectDnsResolver("resolver.example:99999"),{configured:true,valid:false});
  assert.deepEqual(inspectCacheDirectory("/var/cache/n-internet"),{configured:true,valid:true});
  assert.deepEqual(inspectCacheDirectory("relative/cache"),{configured:true,valid:false});
  assert.deepEqual(inspectCacheDirectory("/var/cache/../etc"),{configured:true,valid:false});
});

test("N-Internet reports invalid configuration without enabling forwarding",()=>{
  const status=getNInternetStatus({env:{
    N_INTERNET_GATEWAY_URL:"http://gateway.example",
    N_INTERNET_DNS_RESOLVER:"resolver.example:99999",
    N_INTERNET_CACHE_DIR:"relative/cache"
  }});
  assert.equal(status.publicInternetGateway.state,"invalid_configuration");
  assert.equal(status.privateDns.state,"invalid_configuration");
  assert.equal(status.edgeCache.state,"invalid_configuration");
  assert.equal(status.networkForwardingActive,false);
  assert.equal(status.publicInternetGateway.verified,false);
  assert.equal(status.privateDns.verified,false);
  assert.equal(status.edgeCache.verified,false);
});

test("N-Internet node enrollment token route requires authenticated owner confirmation",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 const inserts=[];
 const pool={
  async query(sql,params=[]){
   if(/CREATE TABLE|CREATE (?:UNIQUE )?INDEX|ALTER TABLE/.test(sql))return{rows:[]};
   if(/INSERT INTO n_internet_enrollment_tokens/.test(sql)){inserts.push({sql,params});return{rows:[]};}
   if(/INSERT INTO n_internet_node_events/.test(sql))return{rows:[]};
   throw new Error("Unexpected SQL: "+sql);
  },
  async connect(){throw new Error("Token issuance must not open a node transaction");}
 };
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"42"};next();},
  pool,ownerDbUserId:"42"
 }));
 const server=app.listen(0);
 try{
  const base="http://127.0.0.1:"+server.address().port+"/api/n-internet";
  const denied=await fetch(base+"/enrollment-tokens",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({ttlMinutes:30})});
  assert.equal(denied.status,400);
  assert.equal(inserts.length,0);
  const approved=await fetch(base+"/enrollment-tokens",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   ttlMinutes:30,confirmation:"CREATE N-INTERNET ENROLLMENT TOKEN"
  })});
  assert.equal(approved.status,201);
  const body=await approved.json();
  assert.equal(body.success,true);
  assert.equal(body.oneTimeSecret,true);
  assert.equal(body.token.length,43);
  assert.equal(JSON.stringify(body).includes("token_hash"),false);
  assert.equal(inserts.length,1);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});

test("N-Internet node management rejects non-owner before touching storage",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 let touched=false;
 const pool={async query(){touched=true;return{rows:[]};},async connect(){touched=true;throw new Error("must not connect");}};
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"99"};next();},
  pool,ownerDbUserId:"42"
 }));
 const server=app.listen(0);
 try{
  const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/n-internet/nodes");
  assert.equal(response.status,403);
  assert.equal(touched,false);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});

test("N-Internet node audit route returns a bounded owner-only event page",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 let receivedLimit=null;
 const pool={
  async query(sql,params=[]){
   if(/CREATE TABLE|CREATE (?:UNIQUE )?INDEX|ALTER TABLE/.test(sql))return{rows:[]};
   if(/SELECT event_id,node_id/.test(sql)){receivedLimit=params[1];return{rows:[{event_id:3,event_type:"node_approved"}]};}
   throw new Error("Unexpected SQL: "+sql);
  },
  async connect(){throw new Error("Audit reads do not open a transaction");}
 };
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"42"};next();},
  pool,ownerDbUserId:"42"
 }));
 const server=app.listen(0);
 try{
  const base="http://127.0.0.1:"+server.address().port+"/api/n-internet/node-events";
  const response=await fetch(base+"?limit=5");
  assert.equal(response.status,200);
   assert.equal(response.headers.get("cache-control"),"private, no-store");
   assert.equal(response.headers.get("cache-control"),"private, no-store");
  const body=await response.json();
  assert.equal(receivedLimit,5);
  assert.equal(body.events[0].event_type,"node_approved");
  const invalid=await fetch(base+"?limit=101");
  assert.equal(invalid.status,400);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});

test("N-Internet node heartbeat authenticates with the per-node token before user-session middleware",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 const nodeId="123e4567-e89b-42d3-a456-426614174000";
 const nodeToken=Buffer.alloc(32,9).toString("base64url");
 const tokenHash=require("node:crypto").createHash("sha256").update(nodeToken).digest("hex");
 let userAuthCalls=0;
 const pool={
  async query(sql,params=[]){
   if(/CREATE TABLE|CREATE (?:UNIQUE )?INDEX|ALTER TABLE/.test(sql))return{rows:[]};
   if(/UPDATE n_internet_nodes SET last_seen_at/.test(sql)){
    if(params[0]!==nodeId||params[1]!==tokenHash)return{rows:[]};
    return{rows:[{node_id:nodeId,state:"active",last_seen_at:"2026-12-29T12:00:00.000Z"}]};
   }
   throw new Error("Unexpected SQL: "+sql);
  },
  async connect(){throw new Error("Heartbeat does not open a transaction");}
 };
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{userAuthCalls++;return res.status(401).json({error:"user JWT required"});},
  pool,ownerDbUserId:"42"
 }));
 const server=app.listen(0);
 try{
  const url="http://127.0.0.1:"+server.address().port+"/api/n-internet/nodes/"+nodeId+"/heartbeat";
  const response=await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+nodeToken}});
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.success,true);
  assert.equal(body.nodeId,nodeId);
  assert.equal(body.networkForwardingActive,false);
  assert.equal(userAuthCalls,0);
  const invalid=await fetch(url,{method:"POST",headers:{Authorization:"Bearer "+"x".repeat(43)}});
  assert.equal(invalid.status,401);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});

test("owner approval returns a one-time heartbeat credential only once",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 const nodeId="123e4567-e89b-42d3-a456-426614174000";
 const pool={
  async query(sql){if(/CREATE TABLE|CREATE (?:UNIQUE )?INDEX|ALTER TABLE/.test(sql))return{rows:[]};throw new Error("Unexpected SQL: "+sql);},
  async connect(){return{
   async query(sql,params=[]){
    if(/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql.trim()))return{rows:[]};
    if(/UPDATE n_internet_nodes SET state='active'/.test(sql))return{rows:[{node_id:nodeId,node_name:"Owner Node",state:"active"}]};
    if(/INSERT INTO n_internet_node_events/.test(sql))return{rows:[]};
    throw new Error("Unexpected client SQL: "+sql);
   },
   release(){}
  };}
 };
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"42"};next();},
  pool,ownerDbUserId:"42"
 }));
 const server=app.listen(0);
 try{
  const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/n-internet/nodes/"+nodeId+"/approve",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({confirmation:"APPROVE N-INTERNET NODE "+nodeId})
  });
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.node.state,"active");
  assert.equal(body.oneTimeSecret,true);
  assert.equal(body.nodeAuthToken.length,43);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});

test("N-Internet overlay address assignment requires exact owner confirmation",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 const nodeId="123e4567-e89b-42d3-a456-426614174000";
 let assigned=null;
 const pool={
  async query(sql){if(/CREATE TABLE|CREATE (?:UNIQUE )?INDEX|ALTER TABLE/.test(sql))return{rows:[]};throw new Error("Unexpected SQL: "+sql);},
  async connect(){return{
   async query(sql,params=[]){
    if(/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql.trim()))return{rows:[]};
    if(/SELECT pg_advisory_xact_lock/.test(sql))return{rows:[]};
    if(/SELECT node_id,node_name,state,host\(overlay_ip\)/.test(sql))return{rows:[{node_id:nodeId,node_name:"Active Node",state:"active",overlay_ip:null}]};
    if(/SELECT host\(overlay_ip\)/.test(sql))return{rows:[]};
    if(/UPDATE n_internet_nodes SET overlay_ip/.test(sql)){assigned=params[2];return{rows:[{node_id:nodeId,node_name:"Active Node",state:"active",overlay_ip:assigned}]};}
    if(/INSERT INTO n_internet_node_events/.test(sql))return{rows:[]};
    throw new Error("Unexpected client SQL: "+sql);
   },
   release(){}
  };}
 };
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"42"};next();},
  pool,ownerDbUserId:"42",wireGuardCidr:"10.203.0.0/24"
 }));
 const server=app.listen(0);
 try{
  const url="http://127.0.0.1:"+server.address().port+"/api/n-internet/nodes/"+nodeId+"/assign-address";
  const denied=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({})});
  assert.equal(denied.status,400);
  const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   confirmation:"ASSIGN N-INTERNET OVERLAY ADDRESS "+nodeId
  })});
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.node.overlay_ip,"10.203.0.2");
  assert.equal(body.configurationApplied,false);
  assert.equal(body.networkForwardingActive,false);
  assert.equal(assigned,"10.203.0.2");
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});

test("WireGuard peer plan endpoint is owner-only and never applies configuration",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 const pool={
  async query(sql){if(/CREATE TABLE|CREATE (?:UNIQUE )?INDEX|ALTER TABLE/.test(sql))return{rows:[]};if(/SELECT node_id,node_name/.test(sql))return{rows:[]};throw new Error("Unexpected SQL: "+sql);},
  async connect(){throw new Error("Read-only peer planning must not open a transaction");}
 };
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"42"};next();},
  pool,ownerDbUserId:"42",wireGuardCidr:"10.203.0.0/24",
  wireGuardServerPublicKey:Buffer.alloc(32,1).toString("base64"),
  wireGuardEndpoint:"vpn.example.com:51820"
 }));
 const server=app.listen(0);
 try{
  const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/n-internet/wireguard/plan");
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.plan.ready,false);
  assert.ok(body.plan.reasons.includes("no_active_nodes"));
  assert.equal(body.plan.configurationApplied,false);
  assert.equal(body.plan.networkForwardingActive,false);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});


test("edge cache health diagnostics are owner-only and never perform destructive repairs",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 let healthCalls=0;
 const edgeCache={
  async checkHealth(){healthCalls++;return{healthy:false,hashMismatches:1,destructiveRepairsPerformed:0};},
  async stats(){return{objects:2,bytes:512,storage:"local-filesystem",upstreamRequiredForMisses:true};}
 };
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"42"};next();},
  ownerDbUserId:"42",edgeCache
 }));
 const server=app.listen(0);
 try{
  const base="http://127.0.0.1:"+server.address().port+"/api/n-internet/cache";
  const health=await fetch(base+"/health");
  assert.equal(health.status,200);
  const report=await health.json();
  assert.equal(report.report.hashMismatches,1);
  assert.equal(report.destructiveRepairsPerformed,0);
  const stats=await fetch(base+"/stats");
  assert.equal(stats.status,200);
  assert.equal((await stats.json()).stats.bytes,512);
  assert.equal(healthCalls,1);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});

test("edge cache diagnostics fail closed when cache is not configured or caller is not owner",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 let role="42";
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:role};next();},
  ownerDbUserId:"42"
 }));
 const server=app.listen(0);
 try{
  const url="http://127.0.0.1:"+server.address().port+"/api/n-internet/cache/health";
  const unavailable=await fetch(url);
  assert.equal(unavailable.status,503);
  role="99";
  const denied=await fetch(url);
  assert.equal(denied.status,403);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});


test("N-Internet sync status is owner-only and reports durable queue without enabling unapproved handlers",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 const queue={async status(){return{persistent:"postgresql",multiProcessSafe:true,total:0,counts:{pending:0,leased:0,conflict:0,dead:0,done:0,discarded:0}};}};
 const worker={status(){return{running:true,allowedOperationTypes:[]};}};
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"42"};next();},
  ownerDbUserId:"42",syncQueue:queue,syncWorker:worker
 }));
 const server=app.listen(0);
 try{
  const url="http://127.0.0.1:"+server.address().port+"/api/n-internet/sync/status";
  const response=await fetch(url);
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.queue.persistent,"postgresql");
  assert.equal(body.queue.multiProcessSafe,true);
  assert.equal(body.worker.running,true);
  assert.equal(body.executionEnabled,false);
  const deniedApp=express();
  deniedApp.use("/api/n-internet",createNInternetRouter({
   authenticateToken:(req,res,next)=>{req.user={id:"99"};next();},
   ownerDbUserId:"42",syncQueue:queue,syncWorker:worker
  }));
  const deniedServer=deniedApp.listen(0);
  try{
   const denied=await fetch("http://127.0.0.1:"+deniedServer.address().port+"/api/n-internet/sync/status");
   assert.equal(denied.status,403);
  }finally{
   await new Promise(resolve=>deniedServer.close(resolve));
  }
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});

test("owner-only lab simulator never reports live internet or activates quota",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 let userId="42";
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:userId};next();},
  ownerDbUserId:"42"
 }));
 const server=app.listen(0);
 try{
  const url="http://127.0.0.1:"+server.address().port+"/api/n-internet/lab/simulation";
  const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   uplink:{present:true,authenticated:true,healthy:true},
   core:{healthy:true},
   ran:{healthy:true,siteAuthorized:true,spectrumAuthorized:true},
   safety:{costApproved:true,regulatoryApproved:true,securityApproved:true},
   requestedQuotaBytes:3000000000
  })});
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.mode,"LAB_SIMULATION");
  assert.equal(body.result.synthetic,true);
  assert.equal(body.result.state,"CORE_READY");
  assert.equal(body.result.internetLive,false);
  assert.equal(body.result.radioTransmissionEnabled,false);
  assert.equal(body.result.forwardingEnabled,false);
  assert.equal(body.result.quotaGrantActivated,false);
  assert.equal(body.result.grantedQuotaBytes,0);
  const invalid=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({shellCommand:"ip route add default"})});
  assert.equal(invalid.status,400);
  userId="99";
  const denied=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
  assert.equal(denied.status,403);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});

test("authenticated satellite status exposes detector and connector without claiming live service",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"42"};next();},
  getStatus:()=>({success:true,overallState:"foundation_only",networkForwardingActive:false})
 }));
 const server=app.listen(0);
 try{
  const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/n-internet/satellite/status");
  assert.equal(response.status,200);
   assert.equal(response.headers.get("cache-control"),"private, no-store");
  const body=await response.json();
  assert.equal(body.detector.state,"NOT_CONFIGURED");
  assert.equal(body.detector.signalLock,false);
  assert.equal(body.connector.state,"NOT_CONFIGURED");
  assert.equal(body.connector.internetLive,false);
  assert.equal(body.internetLive,false);
  assert.equal(body.networkForwardingActive,false);
  assert.equal(body.quotaGrantActivated,false);
 }finally{await new Promise(resolve=>server.close(resolve));}
});

 
test("gateway readiness endpoint is owner-only and never enables forwarding",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 let userId="42";
 const evidence={
  providerAuthenticated:true,terminalOnline:true,uplinkHealthy:true,gatewayReachable:true,
  coreHealthy:true,ranHealthy:true,siteAuthorized:true,spectrumAuthorized:true,
  meterReconciled:true,costApproved:true,regulatoryApproved:true,securityApproved:true,
  emergencyStopActive:false,observedAt:new Date().toISOString()
 };
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:userId};next();},
  ownerDbUserId:"42",getGatewayReadinessEvidence:()=>evidence
 }));
 const server=app.listen(0);
 try{
  const url="http://127.0.0.1:"+server.address().port+"/api/n-internet/gateway/readiness";
  const response=await fetch(url);
  assert.equal(response.status,200);
   assert.equal(response.headers.get("cache-control"),"private, no-store");
  const body=await response.json();
  assert.equal(body.gatewayReadiness.readinessEvidenceComplete,true);
  assert.equal(body.gatewayReadiness.networkForwardingActive,false);
  assert.equal(body.gatewayReadiness.internetLive,false);
  userId="99";
  const denied=await fetch(url);
  assert.equal(denied.status,403);
 }finally{await new Promise(resolve=>server.close(resolve));}
});

test("satellite ephemeris prediction is owner-only and fails closed without observer configuration",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 const previousLat=process.env.N_INTERNET_SATELLITE_OBSERVER_LAT;
 const previousLon=process.env.N_INTERNET_SATELLITE_OBSERVER_LON;
 delete process.env.N_INTERNET_SATELLITE_OBSERVER_LAT;
 delete process.env.N_INTERNET_SATELLITE_OBSERVER_LON;
 let userId="42";
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:userId};next();},
  ownerDbUserId:"42"
 }));
 const server=app.listen(0);
 try{
  const url="http://127.0.0.1:"+server.address().port+"/api/n-internet/satellite/ephemeris/predict";
  const response=await fetch(url,{method:"POST"});
  assert.equal(response.status,503);
   assert.equal(response.headers.get("cache-control"),"private, no-store");
  const body=await response.json();
  assert.equal(body.code,"N_INTERNET_SATELLITE_OBSERVER_NOT_CONFIGURED");
  assert.equal(body.signalLock,false);
  userId="99";
  const denied=await fetch(url,{method:"POST"});
  assert.equal(denied.status,403);
 }finally{
  if(previousLat===undefined)delete process.env.N_INTERNET_SATELLITE_OBSERVER_LAT;else process.env.N_INTERNET_SATELLITE_OBSERVER_LAT=previousLat;
  if(previousLon===undefined)delete process.env.N_INTERNET_SATELLITE_OBSERVER_LON;else process.env.N_INTERNET_SATELLITE_OBSERVER_LON=previousLon;
  await new Promise(resolve=>server.close(resolve));
 }
});

test("satellite ephemeris prediction rejects out-of-range observer coordinates",async()=>{
 const express=require("express");
 const {createNInternetRouter}=require("./n-internet");
 const previousLat=process.env.N_INTERNET_SATELLITE_OBSERVER_LAT;
 const previousLon=process.env.N_INTERNET_SATELLITE_OBSERVER_LON;
 process.env.N_INTERNET_SATELLITE_OBSERVER_LAT="91";
 process.env.N_INTERNET_SATELLITE_OBSERVER_LON="30";
 const app=express();app.use(express.json());
 app.use("/api/n-internet",createNInternetRouter({
  authenticateToken:(req,res,next)=>{req.user={id:"42"};next();},
  ownerDbUserId:"42"
 }));
 const server=app.listen(0);
 try{
  const url="http://127.0.0.1:"+server.address().port+"/api/n-internet/satellite/ephemeris/predict";
  const response=await fetch(url,{method:"POST"});
  assert.equal(response.status,503);
  const body=await response.json();
  assert.equal(body.code,"N_INTERNET_SATELLITE_OBSERVER_INVALID");
  assert.equal(body.signalLock,false);
  assert.equal(body.internetLive,false);
 }finally{
  if(previousLat===undefined)delete process.env.N_INTERNET_SATELLITE_OBSERVER_LAT;else process.env.N_INTERNET_SATELLITE_OBSERVER_LAT=previousLat;
  if(previousLon===undefined)delete process.env.N_INTERNET_SATELLITE_OBSERVER_LON;else process.env.N_INTERNET_SATELLITE_OBSERVER_LON=previousLon;
  await new Promise(resolve=>server.close(resolve));
 }
});