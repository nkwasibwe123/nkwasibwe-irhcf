"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {createNInternetNodeRegistry,validatePublicKey,validateCapabilities,nodeLivenessState}=require("./n-internet-node-registry");

function fakePool(){
 const tokens=new Map(),nodes=new Map(),events=[];
 function event(row){events.push(row);}
 function recordEvent(sql,params){
  const literal=sql.match(/VALUES\\s*\\([^)]*'([a-z_]+)'\\s*,\\s*\\$(\\d+)::jsonb/i);
  const eventType=literal?literal[1]:params[3];
  const details=literal?params[Number(literal[2])-1]:params[4];
  const nodeId=/VALUES\\s*\\(\\$1,\\s*NULL,/.test(sql)?null:params[1];
  event({owner_user_id:params[0],node_id:nodeId,actor_user_id:literal&&nodeId===null?params[1]:params[2],event_type:eventType,details});
 }
 const pool={
  tokens,nodes,events,
  async query(sql,params=[]){
   if(/CREATE TABLE|CREATE (?:UNIQUE )?INDEX|ALTER TABLE/.test(sql))return{rows:[]};
   if(/INSERT INTO n_internet_enrollment_tokens/.test(sql)){
    tokens.set(params[0],{token_hash:params[0],owner_user_id:params[1],expires_at:params[2],used_at:null});return{rows:[]};
   }
   if(/INSERT INTO n_internet_node_events/.test(sql)){
    recordEvent(sql,params);return{rows:[]};
   }
   if(/SELECT node_id,node_name/.test(sql)){
    const selected=[...nodes.values()].filter(n=>n.owner_user_id===params[0]&&(!/state='active'/.test(sql)||n.state==="active"));
    return{rows:selected.map(n=>({...n,overlay_ip:n.overlay_ip||null}))};
   }
   if(/UPDATE n_internet_nodes SET last_seen_at/.test(sql)){
    const node=nodes.get(params[0]);
    if(!node||node.state!=="active"||node.node_auth_token_hash!==params[1])return{rows:[]};
    if(!node.last_seen_at||new Date(node.last_seen_at)<new Date(Date.now()-30000))node.last_seen_at=new Date().toISOString();
    return{rows:[{node_id:node.node_id,state:node.state,last_seen_at:node.last_seen_at}]};
   }
   if(/SELECT event_id,node_id/.test(sql))return{rows:events.slice().reverse().filter(e=>e.owner_user_id===params[0]).slice(0,params[1])};
   throw new Error("Unexpected pool query: "+sql);
  },
  async connect(){
   return{
    async query(sql,params=[]){
     if(/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql.trim()))return{rows:[]};
     if(/SELECT pg_advisory_xact_lock/.test(sql))return{rows:[]};
     if(/SELECT node_id,node_name,state,host\(overlay_ip\)/.test(sql)){
      const node=nodes.get(params[0]);
      return{rows:node&&node.owner_user_id===params[1]?[{node_id:node.node_id,node_name:node.node_name,state:node.state,overlay_ip:node.overlay_ip||null}]:[]};
     }
     if(/SELECT host\(overlay_ip\)/.test(sql)){
      return{rows:[...nodes.values()].filter(n=>n.owner_user_id===params[0]&&n.overlay_ip).map(n=>({overlay_ip:n.overlay_ip}))};
     }
     if(/UPDATE n_internet_nodes SET overlay_ip/.test(sql)){
      const node=nodes.get(params[0]);
      if(!node||node.owner_user_id!==params[1]||node.state!=="active"||node.overlay_ip)return{rows:[]};
      node.overlay_ip=params[2];
      return{rows:[{node_id:node.node_id,node_name:node.node_name,state:node.state,overlay_ip:node.overlay_ip}]};
     }
     if(/SELECT token_hash FROM n_internet_enrollment_tokens/.test(sql)){
      const token=tokens.get(params[0]);
      return{rows:token&&token.owner_user_id===params[1]&&!token.used_at&&new Date(token.expires_at)>new Date()?[{token_hash:token.token_hash}]:[]};
     }
     if(/INSERT INTO n_internet_nodes/.test(sql)){
      if([...nodes.values()].some(n=>n.wireguard_public_key===params[3])){const e=new Error("duplicate");e.code="23505";throw e;}
      const row={node_id:params[0],owner_user_id:params[1],node_name:params[2],wireguard_public_key:params[3],capabilities:JSON.parse(params[4]),state:"pending",created_at:new Date().toISOString()};
      nodes.set(row.node_id,row);return{rows:[row]};
     }
     if(/UPDATE n_internet_enrollment_tokens/.test(sql)){
      const token=tokens.get(params[0]);if(token)token.used_at=new Date().toISOString();return{rows:[]};
     }
     if(/INSERT INTO n_internet_node_events/.test(sql)){
      recordEvent(sql,params);return{rows:[]};
     }
     if(/UPDATE n_internet_nodes SET state='active'/.test(sql)){
      const node=nodes.get(params[0]);if(!node||node.owner_user_id!==params[1]||node.state!=="pending")return{rows:[]};
      node.state="active";node.approved_at=new Date().toISOString();node.node_auth_token_hash=params[2];return{rows:[node]};
     }
     if(/UPDATE n_internet_nodes SET state='revoked'/.test(sql)){
      const node=nodes.get(params[0]);if(!node||node.owner_user_id!==params[1]||!["pending","active"].includes(node.state))return{rows:[]};
      node.state="revoked";node.revoked_at=new Date().toISOString();node.node_auth_token_hash=null;return{rows:[node]};
     }
     throw new Error("Unexpected client query: "+sql);
    },
    release(){}
   };
  }
 };
 return pool;
}

const publicKey=Buffer.alloc(32,7).toString("base64");

test("validates canonical WireGuard public keys and capability allowlist",()=>{
 assert.equal(validatePublicKey(publicKey),true);
 assert.equal(validatePublicKey("private-key"),false);
 assert.deepEqual(validateCapabilities(["local_cache","private_dns"]),["local_cache","private_dns"]);
 assert.throws(()=>validateCapabilities(["relay"]),/unsupported/);
 assert.throws(()=>validateCapabilities(["worker","worker"]),/duplicate/);
});

test("issues one-time enrollment token, enrolls pending node and prevents token reuse",async()=>{
 const pool=fakePool(),registry=createNInternetNodeRegistry(pool,{ownerUserId:"42"});
 const issued=await registry.issueEnrollmentToken({ttlMinutes:30},"42");
 assert.equal(issued.token.length,43);
 assert.equal(pool.tokens.size,1);
 const node=await registry.enrollNode({
  token:issued.token,nodeName:"Kigali Edge",publicKey,capabilities:["local_cache","lan_service_discovery"]
 },"42");
 assert.match(node.node_id,/^[0-9a-f-]{36}$/i);
 assert.equal(node.state,"pending");
 assert.deepEqual(node.capabilities,["local_cache","lan_service_discovery"]);
 await assert.rejects(registry.enrollNode({
  token:issued.token,nodeName:"Second Edge",publicKey:Buffer.alloc(32,8).toString("base64"),capabilities:[]
 },"42"),/invalid, expired, or already used/);
 assert.equal((await registry.listNodes("42")).length,1);
 assert.equal(pool.events.some(event=>event.event_type==="node_enrolled"),true);
});

test("requires owner identity and bounded token lifetime",async()=>{
 const registry=createNInternetNodeRegistry(fakePool(),{ownerUserId:"42"});
 await assert.rejects(registry.issueEnrollmentToken({ttlMinutes:30},"7"),/verified platform owner/);
 await assert.rejects(registry.issueEnrollmentToken({ttlMinutes:1441},"42"),/between 5 and 1440/);
});

test("owner approves and revokes nodes with durable state transitions",async()=>{
 const pool=fakePool(),registry=createNInternetNodeRegistry(pool,{ownerUserId:"42"});
 const issued=await registry.issueEnrollmentToken({ttlMinutes:60},"42");
 const node=await registry.enrollNode({token:issued.token,nodeName:"Owner Phone",publicKey,capabilities:[]},"42");
 const approval=await registry.approveNode(node.node_id,"42");
 assert.equal(approval.node.state,"active");
 assert.equal(approval.nodeAuthToken.length,43);
 const heartbeat=await registry.heartbeatNode(node.node_id,approval.nodeAuthToken);
 assert.equal(heartbeat.state,"active");
 assert.ok(heartbeat.last_seen_at);
 assert.equal(await registry.heartbeatNode(node.node_id,"invalid-token"),null);
 const revocation=await registry.revokeNode(node.node_id,"42");
 assert.equal(revocation.node.state,"revoked");
 assert.equal(await registry.heartbeatNode(node.node_id,approval.nodeAuthToken),null);
 assert.equal(await registry.approveNode(node.node_id,"42"),null);
 assert.deepEqual(pool.events.map(event=>event.event_type),[
  "enrollment_token_issued","node_enrolled","node_approved","node_revoked"
 ]);
});

test("lists bounded newest-first node lifecycle audit events for the owner",async()=>{
 const pool=fakePool(),registry=createNInternetNodeRegistry(pool,{ownerUserId:"42"});
 const issued=await registry.issueEnrollmentToken({ttlMinutes:30},"42");
 const node=await registry.enrollNode({token:issued.token,nodeName:"Audit Node",publicKey,capabilities:[]},"42");
 await registry.approveNode(node.node_id,"42");
 const events=await registry.listEvents("42",2);
 assert.equal(events.length,2);
 assert.deepEqual(events.map(event=>event.event_type),["node_approved","node_enrolled"]);
 await assert.rejects(registry.listEvents("7",10),/verified platform owner/);
 await assert.rejects(registry.listEvents("42",101),/between 1 and 100/);
});

test("classifies node API heartbeat freshness without claiming tunnel reachability",()=>{
 const now=new Date("2026-12-29T12:00:00.000Z");
 assert.equal(nodeLivenessState(null,now),"never_seen");
 assert.equal(nodeLivenessState("2026-12-29T11:59:30.000Z",now),"recent_api_heartbeat");
 assert.equal(nodeLivenessState("2026-12-29T11:50:00.000Z",now),"stale_api_heartbeat");
 assert.equal(nodeLivenessState("invalid",now),"unknown");
});

test("assigns a unique persistent overlay address only to an approved node",async()=>{
 const pool=fakePool(),registry=createNInternetNodeRegistry(pool,{ownerUserId:"42",overlayCidr:"10.203.0.0/24"});
 const issued=await registry.issueEnrollmentToken({ttlMinutes:30},"42");
 const node=await registry.enrollNode({token:issued.token,nodeName:"Overlay Node",publicKey,capabilities:[]},"42");
 await assert.rejects(registry.assignOverlayAddress(node.node_id,"42"),/approved active node/);
 await registry.approveNode(node.node_id,"42");
 const assigned=await registry.assignOverlayAddress(node.node_id,"42");
 assert.equal(assigned.overlay_ip,"10.203.0.2");
 const again=await registry.assignOverlayAddress(node.node_id,"42");
 assert.equal(again.overlay_ip,"10.203.0.2");
 assert.equal(pool.events.some(event=>event.event_type==="node_overlay_address_assigned"),true);
});

test("fails closed when no private overlay CIDR is configured",async()=>{
 const registry=createNInternetNodeRegistry(fakePool(),{ownerUserId:"42"});
 await assert.rejects(registry.assignOverlayAddress("123e4567-e89b-42d3-a456-426614174000","42"),error=>error.code==="N_INTERNET_OVERLAY_CIDR_NOT_CONFIGURED");
});

test("builds a non-applied WireGuard peer plan from active nodes with assigned overlay addresses",async()=>{
 const serverPublicKey=Buffer.alloc(32,1).toString("base64");
 const nodeKey=Buffer.alloc(32,3).toString("base64");
 const registry=createNInternetNodeRegistry(fakePool(),{
  ownerUserId:"42",overlayCidr:"10.203.0.0/24",
  wireGuardServerPublicKey:serverPublicKey,wireGuardEndpoint:"vpn.example.com:51820"
 });
 const issued=await registry.issueEnrollmentToken({ttlMinutes:60},"42");
 const node=await registry.enrollNode({token:issued.token,nodeName:"Planner Node",publicKey:nodeKey,capabilities:[]},"42");
 await registry.approveNode(node.node_id,"42");
 await registry.assignOverlayAddress(node.node_id,"42");
 const plan=await registry.getWireGuardPlan("42");
 assert.equal(plan.ready,true);
 assert.equal(plan.configuredPeerCount,1);
 assert.match(plan.serverPeerConfig,/AllowedIPs = 10\.203\.0\.2\/32/);
 assert.equal(plan.configurationApplied,false);
 assert.equal(plan.networkForwardingActive,false);
});

test("WireGuard peer plan fails closed when endpoint or server public key is absent",async()=>{
 const registry=createNInternetNodeRegistry(fakePool(),{ownerUserId:"42",overlayCidr:"10.203.0.0/24"});
 const plan=await registry.getWireGuardPlan("42");
 assert.equal(plan.ready,false);
 assert.ok(plan.reasons.includes("server_public_key_missing_or_invalid"));
 assert.ok(plan.reasons.includes("wireguard_endpoint_missing_or_invalid"));
 assert.equal(plan.privateKeysIncluded,false);
});
