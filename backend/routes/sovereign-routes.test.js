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
  app.use("/api/sovereign",createSovereignRouter({
    authenticateToken:(req,_res,next)=>{req.user={id:7};next();},
    statusProvider:async()=>({autonomy:{zeroCostMode:true,monthlyBudgetRwf:0,localModelReady:false,sandboxReady:false,sandboxZeroCostVerified:false,lifecycleReady:true,buildWorkerEnabled:false}})
  }));
  await withServer(app,async base=>{
    const response=await fetch(base+"/api/sovereign/status");
    assert.equal(response.status,200);
    const body=await response.json();
    assert.equal(body.capabilities.autonomy.ready,false);
    assert.ok(body.capabilities.autonomy.blockers.includes("LOCAL_MODEL_NOT_READY"));
    assert.equal(body.capabilities.externalSystems.bypassAvailable,false);
  });
});
test("sovereign status fails closed when status provider fails",async()=>{
  const app=express();
  app.use("/api/sovereign",createSovereignRouter({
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
