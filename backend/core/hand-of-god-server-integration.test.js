"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHandOfGodServerIntegration,findPlanConsentGrant}=require("./hand-of-god-server-integration");

function fakePool(ownerExists=true){
 const queries=[];
 return {
  queries,
  async query(sql,values=[]){
   queries.push({sql,values});
   if(sql.includes("FROM users WHERE id=$1"))return {rows:ownerExists?[{id:values[0]}]:[]};
   if(sql.includes("FROM users WHERE LOWER(email)=LOWER($1)"))return {rows:ownerExists && values[0]==="owner@example.com"?[{id:321}]:[]};
   return {rows:[]};
  },
  async connect(){
   const client={
    async query(sql,values=[]){queries.push({sql,values});return {rows:[]};},
    release(){}
   };
   return client;
  }
 };
}
test("initializes durable state schema but leaves consent disabled without configured owner",async()=>{
 const pool=fakePool(),integration=createHandOfGodServerIntegration({pool});
 const status=await integration.initialize();
 assert.equal(status.initialized,true);
 assert.equal(status.stateRepository,"ready");
 assert.equal(status.consentRepository,"disabled");
 assert.equal(status.executionEnabled,false);
 assert.equal(integration.getRepositories().consentRepository,null);
});
test("enables consent repository only after configured owner ID resolves to a real user",async()=>{
 const pool=fakePool(true),integration=createHandOfGodServerIntegration({pool,ownerUserId:"1200680182921081",ownerDbUserId:"123"});
 const status=await integration.initialize();
 assert.equal(status.ownerConfigured,true);
 assert.equal(status.ownerVerified,true);
 assert.equal(status.consentRepository,"ready");
 assert.ok(integration.getRepositories().consentRepository);
 assert.ok(integration.getRepositories().agentIdentityRepository);
 assert.ok(integration.getRepositories().executionEvidenceRepository);
 assert.ok(integration.getRepositories().verifierRegistry);
 assert.equal(status.verifierRegistry,"ready");
 assert.equal(status.executionEvidenceRepository,"ready");
 assert.equal(status.verifierRegistry,"ready");
 assert.equal(status.workerIdentityRepository,"ready");
 const runtimes=integration.getRuntimeServices();
 assert.ok(runtimes.departmentRegistry);
 assert.ok(runtimes.collaborationService);
 assert.equal(typeof runtimes.authorizeDepartmentProposal,"function");
 assert.equal(runtimes.verifyProposalCompletion,undefined);
 assert.equal((await runtimes.collaborationService.getStatus()).initialized,true);
 assert.equal(typeof integration.runWithActor,"function");
 assert.equal(await integration.getRepositories().agentIdentityRepository.resolveAgentId("2"),null);
 assert.ok(pool.queries.some(q=>q.sql.includes("FROM users WHERE id=$1")));
});
test("keeps durable plan creation and status available without enabling sandbox execution",async()=>{
 const integration=createHandOfGodServerIntegration({pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123"});
 const status=await integration.initialize();
 const services=integration.getRuntimeServices();
 assert.equal(status.parallelPlanPersistence,"ready");
 assert.equal(status.parallelTaskCoordinator,"disabled");
 assert.equal(typeof services.createParallelPlan,"function");
 assert.equal(typeof services.getParallelPlanStatus,"function");
 assert.equal(services.executeParallelPlan,null);
 assert.equal(status.executionEnabled,false);
});

test("resolves the configured owner email to one existing user ID",async()=>{
 const pool=fakePool(true),integration=createHandOfGodServerIntegration({pool,ownerUserEmail:"OWNER@example.com"});
 const status=await integration.initialize();
 assert.equal(status.ownerConfigured,true);
 assert.equal(status.ownerVerified,true);
 assert.equal(integration.getOwnerUserId(),"321");
 assert.ok(pool.queries.some(q=>q.sql.includes("LOWER(email)=LOWER($1)")&&q.values[0]==="owner@example.com"));
 assert.ok(integration.getRepositories().consentRepository);
});
test("fails closed when the configured owner email does not resolve",async()=>{
 const integration=createHandOfGodServerIntegration({pool:fakePool(false),ownerUserEmail:"owner@example.com"});
 const status=await integration.initialize();
 assert.equal(status.ownerConfigured,true);
 assert.equal(status.ownerVerified,false);
 assert.equal(integration.getOwnerUserId(),null);
 assert.equal(integration.getRepositories().consentRepository,null);
});
test("rejects malformed owner email configuration",()=>{
 assert.throws(()=>createHandOfGodServerIntegration({pool:fakePool(),ownerUserEmail:"not-an-email"}),/valid email address/);
});
test("fails closed when configured owner does not exist",async()=>{
 const integration=createHandOfGodServerIntegration({pool:fakePool(false),ownerUserId:"missing-owner"});
 const status=await integration.initialize();
 assert.equal(status.ownerConfigured,true);
 assert.equal(status.ownerVerified,false);
 assert.equal(status.consentRepository,"disabled");
 assert.equal(integration.getRepositories().consentRepository,null);
 assert.equal(integration.getRepositories().agentIdentityRepository,null);
});
test("rejects malformed configured owner identifiers",()=>{
 assert.throws(()=>createHandOfGodServerIntegration({pool:fakePool(),ownerUserId:"*"}),/valid external owner identity/);
});
test("does not expose repositories before successful initialization",()=>{
 const integration=createHandOfGodServerIntegration({pool:fakePool()});
 assert.throws(()=>integration.getRepositories(),/not initialized/);
});

test("only enables independent task completion verification when trusted verifier policy is injected",async()=>{
 const integration=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  isIndependentVerifier:async({verifierId,assigneeId})=>verifierId==="reviewer-9"&&verifierId!==assigneeId
 });
 const status=await integration.initialize();
 assert.equal(status.executionEvidenceRepository,"ready");
 assert.equal(status.independentCompletionVerifier,"owner_managed_registry");
 assert.equal(status.parallelTaskCoordinator,"disabled");
 assert.equal(status.executionEnabled,false);
});

test("exposes sandbox worker factory only when trusted job planning is configured",async()=>{
 const withoutPlanner=createHandOfGodServerIntegration({pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123"});
 await withoutPlanner.initialize();
 assert.equal(withoutPlanner.getStatus().sandboxWorkerAdapter,"disabled");
 assert.equal(withoutPlanner.getRuntimeServices().createSandboxWorkerAdapter,null);
 const withPlanner=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  prepareSandboxJob:async()=>({files:[{name:"test.js",content:"ok"}],command:"node --test"}),
  runSandboxCommand:async()=>({passed:true,exitCode:0,isolation:"hardened_container",runnerId:"123e4567-e89b-12d3-a456-426614174000"})
 });
 await withPlanner.initialize();
 assert.equal(withPlanner.getStatus().sandboxWorkerAdapter,"planner_ready_runner_unverified");
 assert.equal(typeof withPlanner.getRuntimeServices().createSandboxWorkerAdapter,"function");
});

test("sandbox worker factory wires the durable execution evidence repository",async()=>{
 const integration=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  sandboxEnv:{IRHCF_SANDBOX_EXECUTION_ENABLED:"true",IRHCF_SANDBOX_ZERO_COST_CONFIRMED:"true"},
  prepareSandboxJob:async()=>({files:[{name:"test.js",content:"ok"}],command:"node --test"}),
  runSandboxCommand:async()=>({
   passed:true,exitCode:0,isolation:"hardened_container",
   runnerId:"123e4567-e89b-12d3-a456-426614174000",
   stdout:"ok",stderr:"",durationMs:1,
   verification:{attestationVerifiedByClient:true,attestationProtocol:"hmac-sha256-v2"}
  })
 });
 await integration.initialize();
 const adapter=integration.getRuntimeServices().createSandboxWorkerAdapter();
 await assert.rejects(adapter.runPart({
  planId:"plan-1",taskId:"task-1",part:{partId:"part-1"},workerId:"agent-1",
  authorization:{allowed:true,grantId:"grant-1"}
 }),/Execution evidence was not persisted/);
});

test("wires a trusted structured template resolver through the manifest planner", async () => {
 const integration=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  sandboxTemplateResolver:async context=>({
   files:[{name:"smoke.test.js",content:"require('node:assert').ok(true);"}],
   command:"node --test",timeoutMs:5000
  })
 });
 await integration.initialize();
 assert.equal(integration.getStatus().sandboxWorkerAdapter,"planner_ready_runner_unverified");
 assert.equal(integration.getStatus().sandboxRunner,"not_probed");
 assert.equal(integration.getStatus().parallelTaskCoordinator,"disabled");
 assert.equal(integration.getStatus().executionEnabled,false);
 assert.equal(typeof integration.getRuntimeServices().createSandboxWorkerAdapter,"function");
});

test("rejects ambiguous direct planner and template resolver configuration", () => {
 assert.throws(()=>createHandOfGodServerIntegration({
  pool:fakePool(true),
  prepareSandboxJob:async()=>({}),
  sandboxTemplateResolver:async()=>({})
 }),/either prepareSandboxJob or sandboxTemplateResolver/);
});


test("does not enable parallel execution without a separately trusted reviewer identity resolver",async()=>{
 const withoutReviewer=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  sandboxTemplateResolver:async()=>({files:[{name:"test.js",content:"ok"}],command:"node --test"})
 });
 await withoutReviewer.initialize();
 assert.equal(withoutReviewer.getStatus().parallelTaskCoordinator,"disabled");
 assert.equal(withoutReviewer.getRuntimeServices().executeParallelPlan,null);
 const reviewerWithoutQualityCheck=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  sandboxTemplateResolver:async()=>({files:[{name:"test.js",content:"ok"}],command:"node --test"}),
  resolveIndependentVerifierPrincipalId:async()=> "456"
 });
 await reviewerWithoutQualityCheck.initialize();
 assert.equal(reviewerWithoutQualityCheck.getStatus().parallelTaskCoordinator,"disabled");
 assert.equal(reviewerWithoutQualityCheck.getRuntimeServices().executeParallelPlan,null);
 const withReviewer=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  sandboxTemplateResolver:async()=>({files:[{name:"test.js",content:"ok"}],command:"node --test"}),
  resolveIndependentVerifierPrincipalId:async()=> "456",
  reviewSandboxResult:async()=>({accepted:true,reason:"approved"})
 });
 await withReviewer.initialize();
 assert.equal(withReviewer.getStatus().parallelTaskCoordinator,"configured_execution_disabled");
 assert.equal(typeof withReviewer.getRuntimeServices().executeParallelPlan,"function");
 assert.equal(withReviewer.getStatus().executionEnabled,false);
});

test("does not inherit owner identity outside an authenticated actor context",async()=>{
 const integration=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123"
 });
 await integration.initialize();
 const services=integration.getRuntimeServices();
 await assert.rejects(
  services.collaborationService.registerAgent({agentId:"agent-security-test",roleId:"software_architect"}),
  /authenticatedActorId/
 );
});

test("parallel consent grant selection requires the exact requested scope", () => {
 const base = {
  state:"active", requester_id:"agent-1", resource:"plan-1",
  actions:["run_authorized_test"], target_ids:["part-1"], grant_id:"grant-1"
 };
 assert.equal(findPlanConsentGrant([{...base,scopes:["selected_device"]}],{
  workerId:"agent-1",planId:"plan-1",partId:"part-1",scope:"selected_project"
 }),null);
 assert.equal(findPlanConsentGrant([{...base,scopes:["selected_project"]}],{
  workerId:"agent-1",planId:"plan-1",partId:"part-1",scope:"selected_project"
 }).grant_id,"grant-1");
 assert.equal(findPlanConsentGrant([{...base,scopes:["selected_project"]}],{
  workerId:"agent-2",planId:"plan-1",partId:"part-1",scope:"selected_project"
 }),null);
 assert.equal(findPlanConsentGrant([{...base,scopes:["selected_project"]}],{
  workerId:"agent-1",planId:"plan-1",partId:"part-2",scope:"selected_project"
 }),null);
});

test("records a successful sandbox health probe without enabling task execution",async()=>{
 const integration=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  probeSandboxRunner:async()=>({
   configured:true,healthEndpointReachable:true,
   backendExecutionEnabled:true,runnerExecutionEnabled:true,executionEnabled:true,
   ready:true,controlPlaneReady:true,executionVerified:true,reason:null
  })
 });
 const status=await integration.initialize();
 assert.equal(status.sandboxRunner,"verified");
 assert.deepEqual(status.sandboxRunnerDiagnostics,{
  configured:true,healthEndpointReachable:true,
  backendExecutionEnabled:true,runnerExecutionEnabled:true,executionEnabled:true,
  ready:true,controlPlaneReady:true,executionVerified:true,reason:null
 });
 assert.equal(status.executionEnabled,false);
 assert.equal(status.parallelTaskCoordinator,"disabled");
});

test("preserves runner liveness while zero-spend policy keeps execution disabled",async()=>{
 const integration=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  probeSandboxRunner:async()=>({
   configured:true,healthEndpointReachable:true,
   backendExecutionEnabled:false,runnerExecutionEnabled:false,executionEnabled:false,
   ready:false,controlPlaneReady:false,executionVerified:false,
   reason:"Sandbox execution is disabled by the zero-spend budget policy."
  })
 });
 const status=await integration.initialize();
 assert.equal(status.sandboxRunner,"not_ready");
 assert.equal(status.sandboxRunnerDiagnostics.healthEndpointReachable,true);
 assert.equal(status.sandboxRunnerDiagnostics.backendExecutionEnabled,false);
 assert.equal(status.sandboxRunnerDiagnostics.runnerExecutionEnabled,false);
 assert.equal(status.sandboxRunnerDiagnostics.executionEnabled,false);
 assert.equal(status.sandboxRunnerDiagnostics.ready,false);
 assert.match(status.sandboxRunnerDiagnostics.reason,/zero-spend/);
 assert.equal(status.executionEnabled,false);
 assert.equal(status.parallelTaskCoordinator,"disabled");
});

test("fails closed with a safe reason code when sandbox health probe throws",async()=>{
 const integration=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  probeSandboxRunner:async()=>{throw new Error("runner unavailable");}
 });
 const status=await integration.initialize();
 assert.equal(status.initialized,true);
 assert.equal(status.sandboxRunner,"not_ready");
 assert.equal(status.sandboxRunnerDiagnostics.ready,false);
 assert.equal(status.sandboxRunnerDiagnostics.executionVerified,false);
 assert.equal(status.sandboxRunnerDiagnostics.reason,"probe_failed");
 assert.equal(status.executionEnabled,false);
});


test("parallel dispatch checks the exact collaboration task before constructing a worker run",async()=>{
 const integration=createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"external-owner",ownerDbUserId:"123",
  sandboxTemplateResolver:async()=>({files:[{name:"test.js",content:"ok"}],command:"node --test"}),
  resolveIndependentVerifierPrincipalId:async()=>"456",
  reviewSandboxResult:async()=>({accepted:true})
 });
 await integration.initialize();
 const services=integration.getRuntimeServices();
 assert.equal(typeof services.executeParallelPlan,"function");
 await assert.rejects(
  integration.runWithActor("123",()=>services.executeParallelPlan("plan-preflight",["agent-1"],"missing-task")),
  /collaboration task must exist, be owner-approved and active/
 );
});

\ntest("refreshes sandbox liveness after a transient startup probe failure without enabling execution", async () => {
 let calls = 0;
 const integration = createHandOfGodServerIntegration({
  pool:fakePool(true),ownerUserId:"1200680182921081",ownerDbUserId:"123",
  probeSandboxRunner:async()=>{
   calls++;
   if(calls===1) return {
    configured:true,healthEndpointReachable:false,
    backendExecutionEnabled:false,runnerExecutionEnabled:false,executionEnabled:false,
    ready:false,controlPlaneReady:false,executionVerified:false,reason:"This operation was aborted"
   };
   return {
    configured:true,healthEndpointReachable:true,
    backendExecutionEnabled:false,runnerExecutionEnabled:false,executionEnabled:false,
    ready:false,controlPlaneReady:false,executionVerified:false,
    reason:"Sandbox execution is disabled by the zero-spend budget policy."
   };
  }
 });
 const initial = await integration.initialize();
 assert.equal(initial.sandboxRunnerDiagnostics.healthEndpointReachable,false);
 const refreshed = await integration.refreshSandboxRunnerStatus({force:true});
 assert.equal(calls,2);
 assert.equal(refreshed.healthEndpointReachable,true);
 assert.equal(refreshed.executionEnabled,false);
 assert.equal(integration.getStatus().sandboxRunnerDiagnostics.healthEndpointReachable,true);
 assert.equal(integration.getStatus().executionEnabled,false);
 assert.equal(integration.getStatus().parallelTaskCoordinator,"disabled");
});
