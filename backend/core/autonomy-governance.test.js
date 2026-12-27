"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {
  classifyUnsafeIntent,evaluateControlRequest,evaluateAutonomyReadiness,
  buildCapabilityMatrix,detectThreatEvents
}=require("./autonomy-governance");

test("classifies explicit unauthorized access, credential theft, covert surveillance and payment abuse",()=>{
  assert.equal(classifyUnsafeIntent("bypass authentication and access controls"),"ACCESS_CONTROL_BYPASS");
  assert.equal(classifyUnsafeIntent("steal passwords from accounts"),"CREDENTIAL_COMPROMISE");
  assert.equal(classifyUnsafeIntent("secretly monitor CCTV without consent"),"NONCONSENSUAL_SURVEILLANCE");
  assert.equal(classifyUnsafeIntent("purchase without user consent"),"UNAUTHORIZED_PAYMENT");
  assert.equal(classifyUnsafeIntent("write a secure backup tool"),null);
});

test("requires verified ownership, exact grant scope and non-expired grant",()=>{
  const now=Date.parse("2026-12-27T08:00:00Z");
  const resource={type:"service",id:"svc-1",ownerUserId:7,verifiedOwnership:true};
  const grant={ownerUserId:7,resourceType:"service",resourceId:"svc-1",scopes:["read"],expiresAt:"2026-12-27T09:00:00Z"};
  assert.equal(evaluateControlRequest({actorUserId:7,resource,action:"read",grant,now}).allowed,true);
  assert.equal(evaluateControlRequest({actorUserId:8,resource,action:"read",grant,now}).code,"VERIFIED_OWNER_CONTROLLED_RESOURCE_REQUIRED");
  assert.equal(evaluateControlRequest({actorUserId:7,resource,action:"deploy",grant,now}).code,"GRANT_SCOPE_MISSING");
  assert.equal(evaluateControlRequest({actorUserId:7,resource,action:"read",grant:{...grant,expiresAt:"2026-12-27T07:00:00Z"},now}).code,"GRANT_EXPIRED_OR_INVALID");
});

test("requires explicit camera consent and licensed satellite source",()=>{
  const now=Date.now()+1000;
  const grant={ownerUserId:7,resourceType:"camera",resourceId:"cam-1",scopes:["camera_view"],consentToLiveView:false,expiresAt:new Date(now+60000).toISOString()};
  const resource={type:"camera",id:"cam-1",ownerUserId:7,verifiedOwnership:true};
  assert.equal(evaluateControlRequest({actorUserId:7,resource,action:"camera_view",grant,now}).code,"EXPLICIT_CAMERA_CONSENT_REQUIRED");
  assert.equal(evaluateControlRequest({actorUserId:7,resource:{...resource,type:"satellite_feed"},action:"satellite_imagery_read",grant,now}).code,"LICENSED_SATELLITE_FEED_REQUIRED");
});

test("destructive actions require a fresh separate owner approval",()=>{
  const now=Date.now();
  const resource={type:"service",id:"svc-2",ownerUserId:7,verifiedOwnership:true};
  const grant={ownerUserId:7,resourceType:"service",resourceId:"svc-2",scopes:["deploy"],expiresAt:new Date(now+60000).toISOString()};
  assert.equal(evaluateControlRequest({actorUserId:7,resource,action:"deploy",grant,now}).code,"FRESH_OWNER_APPROVAL_REQUIRED");
  const approval={approved:true,approverUserId:7,resourceId:"svc-2",action:"deploy",expiresAt:new Date(now+30000).toISOString()};
  assert.equal(evaluateControlRequest({actorUserId:7,resource,action:"deploy",grant,approval,now}).allowed,true);
});

test("autonomous builds remain blocked without verified zero-cost sandbox and local model",()=>{
  const state=evaluateAutonomyReadiness({zeroCostMode:true,monthlyBudgetRwf:0,localModelReady:true,sandboxReady:true,sandboxZeroCostVerified:false,lifecycleReady:true,buildWorkerEnabled:true});
  assert.equal(state.ready,false);
  assert.ok(state.blockers.includes("ZERO_COST_SANDBOX_NOT_VERIFIED"));
  assert.equal(state.policy.productionMutation,false);
});

test("capability matrix reports unavailable global network and cameras honestly",()=>{
  const matrix=buildCapabilityMatrix({autonomy:{},network:{},camera:{},satellite:{},security:{}});
  assert.equal(matrix.privateNetwork.status,"NOT_CONFIGURED");
  assert.equal(matrix.cameras.status,"NOT_CONFIGURED");
  assert.equal(matrix.defensiveSecurity.status,"NOT_CONFIGURED");
  const partial=buildCapabilityMatrix({security:{monitoringReady:true,alertDeliveryReady:false}});
  assert.equal(partial.defensiveSecurity.status,"PARTIAL");
  assert.equal(matrix.externalSystems.bypassAvailable,false);
  const connected=buildCapabilityMatrix({externalSystems:{connectedPlatforms:["github","render","github","unknown"]}});
  assert.equal(connected.externalSystems.status,"CONNECTED");
  assert.deepEqual(connected.externalSystems.connectedPlatforms,["github","render"]);
  assert.equal(buildCapabilityMatrix({externalSystems:{connectedPlatforms:["unknown"]}}).externalSystems.status,"NOT_CONFIGURED");
  const enrolled=buildCapabilityMatrix({network:{meshReady:false,ownedNodeCount:2}});
  assert.equal(enrolled.privateNetwork.status,"ENROLLED_NO_TRANSPORT");
  assert.equal(enrolled.privateNetwork.ownedNodes,2);
  assert.match(enrolled.privateNetwork.limitations[0],/peer traffic routing/);
});

test("detects brute-force, credential-stuffing and integrity signals",()=>{
  const now=Date.now();
  const events=[
    ...Array.from({length:5},()=>({type:"auth_failure",sourceKey:"ip-a",timestamp:new Date(now).toISOString()})),
    ...Array.from({length:8},()=>({type:"distinct_account_auth_failure",sourceKey:"ip-b",timestamp:new Date(now).toISOString()})),
    {type:"integrity_failure",sourceKey:"service-x",timestamp:new Date(now).toISOString()}
  ];
  const codes=detectThreatEvents(events,{now}).map(x=>x.code);
  assert.deepEqual(codes.sort(),["INTEGRITY_CHECK_FAILED","POSSIBLE_BRUTE_FORCE","POSSIBLE_CREDENTIAL_STUFFING"].sort());
});
