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
 for(const key of ["GET /status","GET /tasks","GET /departments/proposals","POST /departments/proposals","POST /departments/proposals/:proposalId/transition","POST /agents","POST /tasks","POST /tasks/:taskId/assign","POST /tasks/:taskId/transition","POST /tasks/:taskId/handoff","GET /consent/grants","POST /consent/grants","DELETE /consent/grants/:grantId"]) {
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

test("normalizes PostgreSQL SERIAL user IDs for owner checks and actor context",()=>{
 const {routes,actorContext}=setup("42");
 const req={user:{id:42}};
 const middleware=routes[1].handlers[0];
 let nextCalled=false;
 middleware(req,response(),()=>{nextCalled=true;});
 assert.equal(nextCalled,true);
 assert.equal(actorContext,"42");
 const ownerGuard=routes.find(route=>route.method==="POST"&&route.path==="/agents").handlers[0];
 let ownerNext=false;
 ownerGuard(req,response(),()=>{ownerNext=true;});
 assert.equal(ownerNext,true);
});

test("rejects invalid numeric actor IDs",()=>{
 const {routes}=setup("1");
 const middleware=routes[1].handlers[0];
 const res=response();
 middleware({user:{id:0}},res,()=>{});
 assert.equal(res.statusCode,401);
 assert.equal(res.body.code,"AUTHENTICATED_ACTOR_REQUIRED");
});
