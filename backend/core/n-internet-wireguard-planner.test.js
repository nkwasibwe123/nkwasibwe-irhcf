"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {buildWireGuardPeerPlan,validateWireGuardEndpoint,validWireGuardPublicKey}=require("./n-internet-wireguard-planner");

const serverPublicKey=Buffer.alloc(32,1).toString("base64");
const nodePublicKey=Buffer.alloc(32,2).toString("base64");

test("validates WireGuard endpoints without accepting URLs or unsafe ports",()=>{
 assert.equal(validateWireGuardEndpoint("vpn.example.com:51820"),"vpn.example.com:51820");
 assert.equal(validateWireGuardEndpoint("203.0.113.8:51820"),"203.0.113.8:51820");
 assert.equal(validateWireGuardEndpoint("[2001:db8::8]:51820"),"[2001:db8::8]:51820");
 for(const endpoint of ["https://vpn.example.com:51820","vpn.example.com:99999","user@vpn.example.com:51820","vpn.example.com/path:51820","vpn.example.com"]){
  assert.equal(validateWireGuardEndpoint(endpoint),null,endpoint);
 }
});

test("validates canonical 32-byte public keys only",()=>{
 assert.equal(validWireGuardPublicKey(serverPublicKey),true);
 assert.equal(validWireGuardPublicKey("private-key"),false);
});

test("builds a non-applied peer and client configuration preview for active assigned nodes",()=>{
 const plan=buildWireGuardPeerPlan({
  cidr:"10.203.0.0/24",
  serverPublicKey,
  endpoint:"vpn.example.com:51820",
  nodes:[{
   node_id:"123e4567-e89b-42d3-a456-426614174000",
   node_name:"Kigali Edge",
   state:"active",
   wireguard_public_key:nodePublicKey,
   overlay_ip:"10.203.0.2"
  }]
 });
 assert.equal(plan.ready,true);
 assert.equal(plan.status,"preview_ready");
 assert.equal(plan.network.gatewayAddress,"10.203.0.1/24");
 assert.match(plan.serverPeerConfig,/AllowedIPs = 10\.203\.0\.2\/32/);
 assert.match(plan.clients[0].config,/PrivateKey = <GENERATE_LOCALLY_ON_NODE>/);
 assert.match(plan.clients[0].config,/AllowedIPs = 10\.203\.0\.0\/24/);
 assert.equal(plan.privateKeysIncluded,false);
 assert.equal(plan.configurationApplied,false);
 assert.equal(plan.networkForwardingActive,false);
 assert.equal(plan.internetDefaultRouteIncluded,false);
});

test("refuses a complete plan when configuration is missing or an active node is unassigned",()=>{
 const missing=buildWireGuardPeerPlan({nodes:[]});
 assert.equal(missing.ready,false);
 assert.ok(missing.reasons.includes("wireguard_private_cidr_missing_or_invalid"));
 const partial=buildWireGuardPeerPlan({
  cidr:"10.203.0.0/24",serverPublicKey,endpoint:"vpn.example.com:51820",
  nodes:[{node_id:"node-1",node_name:"Pending address",state:"active",wireguard_public_key:nodePublicKey,overlay_ip:null}]
 });
 assert.equal(partial.ready,false);
 assert.equal(partial.unassignedNodes[0].reason,"overlay_address_not_assigned");
 assert.equal(partial.networkForwardingActive,false);
});
