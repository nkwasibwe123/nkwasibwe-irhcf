"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http");
const express=require("express");
const {createLocalWorkerRouter,ensureLocalWorkerSchema}=require("./local-worker-routes");

function fakePool(){
 const state={worker:null,task:null,queries:[]};
 async function query(sql,params=[]){
  state.queries.push(sql);
  if(sql.includes("INSERT INTO local_ai_workers")){state.worker={id:params[0],user_id:params[1],token_hash:params[2],revoked_at:null};return{rowCount:1,rows:[]};}
  if(sql.includes("SELECT id,user_id,token_hash FROM local_ai_workers"))return{rowCount:state.worker&&!state.worker.revoked_at?1:0,rows:state.worker&&!state.worker.revoked_at?[state.worker]:[]};
  if(sql.includes("SELECT id,label,last_seen_at,created_at FROM local_ai_workers"))return{rowCount:state.worker&&!state.worker.revoked_at?1:0,rows:state.worker&&!state.worker.revoked_at?[{id:state.worker.id,label:"Test phone",last_seen_at:new Date(),created_at:new Date()}]:[]};
  if(sql.includes("UPDATE local_ai_workers SET last_seen_at"))return{rowCount:1,rows:[]};
  if(sql.includes("UPDATE local_ai_workers SET revoked_at")){if(state.worker)state.worker.revoked_at=new Date();return{rowCount:1,rows:[]};}
  if(sql.includes("INSERT INTO tasks")){state.task={id:41,user_id:7,task:params[1],status:"WAITING_FOR_TOOL",metadata:JSON.parse(params[2]),attempts:0};return{rowCount:1,rows:[state.task]};}
  if(sql.includes("UPDATE tasks SET progress=")){if(state.task?.status!=="RUNNING")return{rowCount:0,rows:[]};return{rowCount:1,rows:[{id:41}]};}
  if(sql.includes("UPDATE tasks SET status='COMPLETED'")){if(state.task?.status!=="RUNNING")return{rowCount:0,rows:[]};state.task.status="COMPLETED";return{rowCount:1,rows:[{id:41,status:"COMPLETED"}]};}
  if(sql.includes("UPDATE tasks SET status=CASE")){if(state.task?.status!=="RUNNING")return{rowCount:0,rows:[]};state.task.status="WAITING_FOR_TOOL";return{rowCount:1,rows:[{id:41,status:state.task.status}]};}
  return{rowCount:0,rows:[]};
 }
 return{state,query,async connect(){return{query:async(sql,params=[])=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return{rowCount:0,rows:[]};
  if(sql.includes("SELECT id,user_id,task,priority,attempts,max_attempts,metadata FROM tasks")){
   return state.task?.status==="WAITING_FOR_TOOL"?{rowCount:1,rows:[state.task]}:{rowCount:0,rows:[]};
  }
  if(sql.includes("UPDATE tasks SET status='RUNNING'")){
   state.task.status="RUNNING";state.task.attempts++;
   return{rowCount:1,rows:[{id:41,task:state.task.task,metadata:state.task.metadata,attempts:state.task.attempts}]};
  }
  return query(sql,params);
 },release(){}};}};
}

test("local worker schema setup creates scoped worker and queue indexes",async()=>{
 const pool=fakePool();await ensureLocalWorkerSchema(pool);
 assert.equal(pool.state.queries.length,3);
 assert.ok(pool.state.queries.some(q=>q.includes("local_ai_workers")));
});

test("authenticated phone worker can enqueue, claim, report progress and complete its own task",async(t)=>{
 const pool=fakePool(),app=express();app.use(express.json());
 const authenticateToken=(req,res,next)=>{req.user={id:7};next();};
 app.use("/api/local-workers",createLocalWorkerRouter({pool,authenticateToken}));
 const server=http.createServer(app);await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base="http://127.0.0.1:"+server.address().port+"/api/local-workers";
 const post=async(path,body={},token)=>fetch(base+path,{method:"POST",headers:{"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{})},body:JSON.stringify(body)});
 const enqueued=await post("/enqueue",{task:"Explain how photosynthesis works."});
 assert.equal(enqueued.status,201);
 assert.equal((await enqueued.json()).task.status,"WAITING_FOR_TOOL");
 const registered=await post("/register",{label:"Test phone"});
 assert.equal(registered.status,201);
 const credential=await registered.json();
 assert.match(credential.token,/^irhcf_phone_v1_/);
 assert.equal((await post("/heartbeat",{},credential.token)).status,200);
 const status=await fetch(base+"/status");
 assert.equal(status.status,200);
 assert.equal((await status.json()).online,true);
 const claim=await post("/claim",{},credential.token);
 assert.equal(claim.status,200);
 assert.equal((await claim.json()).task.id,41);
 assert.equal((await post("/41/progress",{progress:35,message:"Thinking"},credential.token)).status,200);
 const completed=await post("/41/complete",{result:"Photosynthesis converts light energy into chemical energy."},credential.token);
 assert.equal(completed.status,200);
 assert.equal((await completed.json()).task.status,"COMPLETED");
 assert.equal((await post("/41/complete",{result:"duplicate"},credential.token)).status,409);
});

test("worker cannot claim or update without a valid worker credential",async(t)=>{
 const pool=fakePool(),app=express();app.use(express.json());
 app.use("/api/local-workers",createLocalWorkerRouter({pool,authenticateToken:(req,res,next)=>{req.user={id:7};next();}}));
 const server=http.createServer(app);await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/local-workers/claim",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
 assert.equal(response.status,401);
});
