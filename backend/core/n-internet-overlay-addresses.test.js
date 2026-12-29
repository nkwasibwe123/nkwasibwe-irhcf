"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {parsePrivateIPv4Cidr,allocateOverlayAddress,ipv4ToNumber,numberToIpv4}=require("./n-internet-overlay-addresses");

test("parses RFC1918 overlay CIDRs and reserves network, gateway and broadcast addresses",()=>{
 const range=parsePrivateIPv4Cidr("10.203.4.17/24");
 assert.equal(range.cidr,"10.203.4.0/24");
 assert.equal(range.gatewayAddress,"10.203.4.1/24");
 assert.equal(range.firstClient,ipv4ToNumber("10.203.4.2"));
 assert.equal(range.allowedIps,"10.203.4.0/24");
 assert.equal(numberToIpv4(range.broadcast),"10.203.4.255");
});

test("rejects public, malformed and unsafe overlay CIDRs",()=>{
 for(const cidr of ["192.0.2.0/24","8.8.8.0/24","10.0.0.0/15","10.0.0.0/30","10.0.0.999/24","10.0.0.0","10.0.0.0/24/extra"]){
  assert.equal(parsePrivateIPv4Cidr(cidr),null,cidr);
 }
});

test("allocates the first unused client address and skips reserved gateway",()=>{
 assert.equal(allocateOverlayAddress("10.203.0.0/24",[]),"10.203.0.2");
 assert.equal(allocateOverlayAddress("10.203.0.0/24",["10.203.0.2","10.203.0.4/32"]),"10.203.0.3");
});

test("fails when the configured overlay subnet has no remaining client addresses",()=>{
 assert.throws(()=>allocateOverlayAddress("10.203.0.0/29",[
  "10.203.0.2","10.203.0.3","10.203.0.4","10.203.0.5","10.203.0.6"
 ]),/no free node addresses/);
 assert.throws(()=>allocateOverlayAddress("203.0.113.0/24",[]),/RFC1918/);
});
