"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHandOfGodRouter}=require("./hand-of-god");

function setup(owner="owner-1"){
 const routes=[];
 const router={
  use(...handlers){routes.push({method:"USE",path:"",handlers});return router;},
  get(path,...handlers){routes.push({method:"GET",path,handlers});return router;},
  post(path,...handlers){routes.push({method:"POST",path,handlers});return router;},
  delete(path,...handlers){routes.push({method:"DELETE",path,handlers});return router;}
 };
 let actorContext=null;
 const integration={
  getOwnerUserId:()=>owner,
  runWithActor:(actorId,callback)=>{actorContext=actorId;return callback();},
  getStatus:()=>({runtimePersistence:"disabled"}),
  getRuntimeServices:()=>({collaborationService:null,departmentRegistry:null}),
  getRepositories:()=>({consentRepository:null})
 };
 const authenticateToken=(_req,_res,next)=>next();
 const built=createHandOfGodRouter({express:{Router:()=>router},integration,authenticateToken});
 return {built,routes,integration,get actorContext(){return actorContext;}};
}
function response(){
 return {statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};
}

test("mounts authenticated HAND OF GOD task and owner consent routes",()=>{
 const {built,routes}=setup();
 assert.ok(built);
 assert.equal(routes[0].method,"USE");
 assert.equal(routes[0].handlers[0].name,"authenticateToken");
 const keys=routes.map(route=>route.method+" "+route.path);
 for(const key of ["GET /me","GET /status","GET /tasks","GET /tasks/:taskId/review-evidence","GET /departments/proposals","POST /departments/proposals","POST /departments/proposals/:proposalId/transition","POST /agents","POST /tasks","POST /tasks/:taskId/assign","POST /tasks/:taskId/transition","POST /tasks/:taskId/handoff","POST /plans","GET /plans/:planId","POST /plans/:planId/execute","GET /consent/grants","POST /consent/grants","GET /consent/grants/:grantId/events","DELETE /consent/grants/:grantId"]) {
  assert.ok(keys.includes(key),key);
 }
});

test("actor middleware establishes trusted authenticated request context",()=>{
 const {routes,integration,actorContext}=setup();
 const middleware=routes[1].handlers[0];
 let nextCalled=false;
 middleware({user:{id:"owner-1"}},response(),()=>{nextCalled=true;});
 assert.equal(nextCalled,true);
});

test("owner-only route rejects non-owner and unconfigured owner",()=>{
 const {routes}=setup();
 const ownerGuard=routes.find(route=>route.method==="POST"&&route.path==="/agents").handlers[0];
 const denied=response();
 let nextCalled=false;
 ownerGuard({user:{id:"other-user"}},denied,()=>{nextCalled=true;});
 assert.equal(denied.statusCode,403);
 assert.equal(nextCalled,false);
 const {routes:unconfigured}=setup(null);
 const unavailable=response();
 unconfigured.find(route=>route.method==="POST"&&route.path==="/agents").handlers[0]({user:{id:"owner-1"}},unavailable,()=>{});
 assert.equal(unavailable.statusCode,503);
});

test("worker identity management routes are owner-only",()=>{
 const {routes}=setup();
 const bind=routes.find(route=>route.method==="POST"&&route.path==="/agents/:agentId/identity");
 const list=routes.find(route=>route.method==="GET"&&route.path==="/agents/identities");
 const revoke=routes.find(route=>route.method==="DELETE"&&route.path==="/agents/identities/:principalId");
 const verifierList=routes.find(route=>route.method==="GET"&&route.path==="/verifiers");
 const verifierAdd=routes.find(route=>route.method==="POST"&&route.path==="/verifiers");
 const verifierRevoke=routes.find(route=>route.method==="DELETE"&&route.path==="/verifiers/:principalId");
 for(const route of [bind,list,revoke,verifierList,verifierAdd,verifierRevoke]){
  assert.equal(route.handlers[0].name,"ownerOnly");
 }
});

test("normalizes numeric authenticated user IDs from the users SERIAL primary key",()=>{
 const {routes,integration}=setup();
 let seen=null;
 integration.runWithActor=(actorId,callback)=>{seen=actorId;return callback();};
 const middleware=routes[1].handlers[0];
 let nextCalled=false;
 middleware({user:{id:42}},response(),()=>{nextCalled=true;});
 assert.equal(nextCalled,true);
 assert.equal(seen,"42");
});


test("parallel plan dispatch is owner-only and forwards exact task and worker IDs",async()=>{
 const {routes,integration}=setup();
 let received=null;
 integration.getRuntimeServices=()=>({
  collaborationService:{},departmentRegistry:{},
  executeParallelPlan:async(...args)=>{received=args;return{completed:true};}
 });
 const route=routes.find(item=>item.method==="POST"&&item.path==="/plans/:planId/execute");
 assert.equal(route.handlers[0].name,"ownerOnly");
 const res=response();
 await route.handlers[1](
  {user:{id:"owner-1"},params:{planId:"plan-4"},body:{taskId:"task-8",workerIds:["agent-1","agent-2"]}},
  res
 );
 assert.equal(res.statusCode,200);
 assert.deepEqual(received,["plan-4",["agent-1","agent-2"],"task-8"]);
});

test("parallel plan dispatch rejects missing task binding",async()=>{
 const {routes,integration}=setup();
 integration.getRuntimeServices=()=>({collaborationService:{},departmentRegistry:{},executeParallelPlan:async()=>({})});
 const route=routes.find(item=>item.method==="POST"&&item.path==="/plans/:planId/execute");
 const res=response();
 await route.handlers[1](
  {user:{id:"owner-1"},params:{planId:"plan-4"},body:{workerIds:["agent-1"]}},
  res
 );
 assert.equal(res.statusCode,400);
 assert.match(res.body.error,/taskId/);
});


test("parallel plan status is owner-only and returns durable snapshot plus audit",async()=>{
 const {routes,integration}=setup();
 integration.getRuntimeServices=()=>({
  collaborationService:{},departmentRegistry:{},
  getParallelPlanStatus:async planId=>({snapshot:{planId,state:"running"},audit:[{sequence:1}]})
 });
 const route=routes.find(item=>item.method==="GET"&&item.path==="/plans/:planId");
 assert.equal(route.handlers[0].name,"ownerOnly");
 const res=response();
 await route.handlers[1]({user:{id:"owner-1"},params:{planId:"plan-3"}},res);
 assert.equal(res.statusCode,200);
 assert.equal(res.body.snapshot.state,"running");
 assert.equal(res.body.audit.length,1);
});

test("authenticated identity self-check exposes only the caller principal and owner readiness flags",async()=>{
 const {routes,integration}=setup("42");
 integration.getStatus=()=>({ownerConfigured:true,ownerVerified:true,runtimePersistence:"ready"});
 const route=routes.find(item=>item.method==="GET"&&item.path==="/me");
 const res=response();
 await route.handlers[0]({user:{id:42}},res);
 assert.equal(res.statusCode,200);
 assert.equal(res.body.principalId,"42");
 assert.equal(res.body.ownerConfigured,true);
 assert.equal(res.body.ownerVerified,true);
 assert.equal(res.body.currentUserIsOwner,true);
 assert.equal(Object.hasOwn(res.body,"ownerUserId"),false);

 const other=response();
 await route.handlers[0]({user:{id:99}},other);
 assert.equal(other.body.currentUserIsOwner,false);
 assert.equal(Object.hasOwn(other.body,"ownerUserId"),false);
});


test("task review evidence route forwards exact task and evidence reference",async()=>{
 const {routes,integration}=setup();
 let received=null;
 integration.getRuntimeServices=()=>({
  collaborationService:{},departmentRegistry:{},
  getTaskReviewEvidence:async input=>{received=input;return{taskId:input.taskId,evidence:{evidenceRef:input.evidenceRef}};}
 });
 const route=routes.find(item=>item.method==="GET"&&item.path==="/tasks/:taskId/review-evidence");
 const res=response();
 await route.handlers[0]({params:{taskId:"task-31"},query:{evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174031"}},res);
 assert.equal(res.statusCode,200);
 assert.deepEqual(received,{taskId:"task-31",evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174031"});
});

test("task completion route forwards exact sandbox evidence part and grant IDs",async()=>{
 const {routes,integration}=setup();
 let received=null;
 integration.getRuntimeServices=()=>({
  collaborationService:{transition:async(...args)=>{received=args;return{taskId:"task-22",state:"completed"};}},
  departmentRegistry:{}
 });
 const route=routes.find(item=>item.method==="POST"&&item.path==="/tasks/:taskId/transition");
 const res=response();
 await route.handlers[0]({
  params:{taskId:"task-22"},
  body:{nextState:"completed",evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174022",evidencePartId:"part-22",evidenceGrantId:"grant-22"}
 },res);
 assert.equal(res.statusCode,200);
 assert.deepEqual(received,[
  "task-22","completed",
  {evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174022",partId:"part-22",grantId:"grant-22"}
 ]);
});

test("consent audit events are owner-only and support a validated event cursor",async()=>{
 const {routes,integration}=setup();
 let received=null;
 integration.getRepositories=()=>({consentRepository:{
  listEvents:async(grantId,afterEventId)=>{received={grantId,afterEventId};return[{event_id:9,event_type:"authorization_denied"}];}
 }});
 const route=routes.find(item=>item.method==="GET"&&item.path==="/consent/grants/:grantId/events");
 assert.equal(route.handlers[0].name,"ownerOnly");
 const res=response();
 await route.handlers[1]({params:{grantId:"grant-7"},query:{afterEventId:"4"}},res);
 assert.equal(res.statusCode,200);
 assert.deepEqual(received,{grantId:"grant-7",afterEventId:4});
 assert.equal(res.body.events[0].event_id,9);
 const invalid=response();
 await route.handlers[1]({params:{grantId:"grant-7"},query:{afterEventId:"-1"}},invalid);
 assert.equal(invalid.statusCode,400);
 assert.match(invalid.body.error,/non-negative integer/);
});

test("issuing a consent grant requires explicit owner confirmation and forwards only grant fields",async()=>{
 const {routes,integration}=setup("owner-1");
 let received=null;
 integration.getRepositories=()=>({consentRepository:{
  issueGrant:async(input,actor)=>{received={input,actor};return{grant_id:input.grantId,state:"active"};}
 }});
 const route=routes.find(item=>item.method==="POST"&&item.path==="/consent/grants");
 assert.equal(route.handlers[0].name,"ownerOnly");
 const denied=response();
 await route.handlers[1]({user:{id:"owner-1"},body:{grantId:"grant-1"}},denied);
 assert.equal(denied.statusCode,400);
 assert.match(denied.body.error,/Explicit owner confirmation/);
 assert.equal(received,null);
 const approved=response();
 await route.handlers[1]({user:{id:"owner-1"},body:{
  ownerApproval:"APPROVE HAND OF GOD CONSENT",
  grantId:"grant-1",requesterId:"agent-1",resource:"plan-1",
  actions:["run_authorized_test"],scopes:["selected_project"],
  targetIds:["part-1"],expiresAt:"2027-01-01T00:00:00.000Z"
 }},approved);
 assert.equal(approved.statusCode,201);
 assert.equal(received.actor,"owner-1");
 assert.equal(received.input.grantId,"grant-1");
 assert.equal(Object.hasOwn(received.input,"ownerApproval"),false);
});

test("consent audit event endpoint returns bounded recent events by default or requested limit",async()=>{
 const {routes,integration}=setup();
 let received=null;
 integration.getRepositories=()=>({consentRepository:{
  listRecentEvents:async(grantId,limit)=>{received={grantId,limit};return[{event_id:12,event_type:"grant_issued"}];}
 }});
 const route=routes.find(item=>item.method==="GET"&&item.path==="/consent/grants/:grantId/events");
 const res=response();
 await route.handlers[1]({params:{grantId:"grant-8"},query:{limit:"8"}},res);
 assert.equal(res.statusCode,200);
 assert.deepEqual(received,{grantId:"grant-8",limit:8});
 assert.equal(res.body.events[0].event_id,12);
 const invalid=response();
 await route.handlers[1]({params:{grantId:"grant-8"},query:{limit:"101"}},invalid);
 assert.equal(invalid.statusCode,400);
 assert.match(invalid.body.error,/between 1 and 100/);
});



test("status endpoint refreshes runner liveness before returning cached runtime diagnostics", async()=>{
 const {routes,integration}=setup();
 let refreshed=0;
 integration.refreshSandboxRunnerStatus=async()=>{refreshed++;};
 integration.getStatus=()=>({runtimePersistence:"disabled",sandboxRunnerDiagnostics:{healthEndpointReachable:true}});
 const route=routes.find(item=>item.method==="GET"&&item.path==="/status");
 const res=response();
 await route.handlers[0]({},res);
 assert.equal(refreshed,1);
 assert.equal(res.body.handOfGod.sandboxRunnerDiagnostics.healthEndpointReachable,true);
});
