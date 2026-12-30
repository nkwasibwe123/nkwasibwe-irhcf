"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {createNInternetPerformancePolicy}=require("./n-internet-performance-policy");

const now=1_800_000_000_000;
function sample(overrides={}) {
  return {
    id:"fiber-1",backhaul:"fiber",costClass:"zero-cost",ownerApproved:true,
    probeState:"online",sampledAt:now,rttMs:8,jitterMs:2,lossPct:0.1,
    downMbps:900,upMbps:400,...overrides
  };
}

test("throughput profile ranks fresh approved measured links by capacity and quality",()=>{
  const policy=createNInternetPerformancePolicy({now:()=>now});
  const result=policy.evaluate([
    sample({id:"wifi-1",backhaul:"wifi",rttMs:25,downMbps:250,upMbps:50}),
    sample({id:"fiber-1",downMbps:900,upMbps:400})
  ],{mode:"throughput"});
  assert.equal(result.selectedGatewayId,"fiber-1");
  assert.deepEqual(result.rankedGatewayIds,["fiber-1","wifi-1"]);
  assert.equal(result.forwardingMayBeEnabled,false);
  assert.equal(result.multipathMayBeEnabled,false);
  assert.equal(result.requiresDataPlaneAndEndToEndVerification,true);
  assert.equal(result.measuredSumOfEligibleLinkCapacity.downMbps,1150);
});

test("latency profile can prefer a lower-bandwidth low-latency link",()=>{
  const policy=createNInternetPerformancePolicy({now:()=>now});
  const result=policy.evaluate([
    sample({id:"big-link",rttMs:120,jitterMs:30,downMbps:1500}),
    sample({id:"low-latency",rttMs:4,jitterMs:1,downMbps:80})
  ],{mode:"latency"});
  assert.equal(result.selectedGatewayId,"low-latency");
});

test("paid links require both explicit policy and owner confirmation",()=>{
  const policy=createNInternetPerformancePolicy({now:()=>now});
  const paid=sample({id:"paid-5g",backhaul:"cellular",costClass:"paid"});
  assert.equal(policy.evaluate([paid],{allowPaidBackhaul:true}).selectedGatewayId,null);
  assert.equal(policy.evaluate([paid],{allowPaidBackhaul:true,ownerConfirmedPaidUsage:true}).selectedGatewayId,"paid-5g");
});

test("stale, unapproved, malformed, and offline samples fail closed",()=>{
  const policy=createNInternetPerformancePolicy({now:()=>now});
  const result=policy.evaluate([
    sample({id:"stale",sampledAt:now-60000}),
    sample({id:"unapproved",ownerApproved:false}),
    sample({id:"offline",probeState:"offline"}),
    sample({id:"bad",lossPct:101})
  ]);
  assert.equal(result.mode,"LOCAL_ONLY");
  assert.equal(result.selectedGatewayId,null);
  assert.equal(result.forwardingMayBeEnabled,false);
});

test("duplicate gateway IDs and string-coerced metrics are excluded",()=>{
  const policy=createNInternetPerformancePolicy({now:()=>now});
  const result=policy.evaluate([
    sample({id:"duplicate",downMbps:100}),
    sample({id:"duplicate",downMbps:900}),
    sample({id:"string-metric",rttMs:"1"})
  ],{mode:"throughput"});
  assert.equal(result.links.length,1);
  assert.equal(result.links[0].id,"duplicate");
  assert.equal(result.measuredSumOfEligibleLinkCapacity.downMbps,100);
});

test("invalid policy inputs and sample age bounds are rejected",()=>{
  assert.throws(()=>createNInternetPerformancePolicy({maxSampleAgeMs:0}),RangeError);
  const policy=createNInternetPerformancePolicy({now:()=>now});
  assert.throws(()=>policy.evaluate({}),TypeError);
  assert.throws(()=>policy.evaluate([],"throughput"),TypeError);
});
