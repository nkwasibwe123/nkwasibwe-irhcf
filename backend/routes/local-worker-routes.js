"use strict";
const crypto = require("node:crypto");
const express = require("express");
const {createPhoneWorkerCredential,verifyPhoneWorkerCredential,readBearerCredential}=require("../core/local-worker-auth");
const LEASE_SECONDS=120, MAX_RESULT_BYTES=256*1024;
async function ensureLocalWorkerSchema(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS local_ai_workers(id UUID PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,token_hash TEXT NOT NULL,label TEXT NOT NULL DEFAULT 'Android local AI',last_seen_at TIMESTAMP,revoked_at TIMESTAMP,created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
 await pool.query(`CREATE INDEX IF NOT EXISTS idx_local_ai_workers_user_active ON local_ai_workers(user_id,created_at DESC) WHERE revoked_at IS NULL`);
 await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_phone_queue ON tasks(priority DESC,created_at ASC) WHERE status='WAITING_FOR_TOOL'`);
}
function createLocalWorkerRouter({pool,authenticateToken}){
 if(!pool||typeof pool.query!=="function"||typeof authenticateToken!=="function")throw new TypeError("pool and authenticateToken are required");
 const router=express.Router();
 router.post("/register",authenticateToken,async(req,res)=>{
  const userId=Number(req.user?.id??req.user?.userId);
  if(!Number.isSafeInteger(userId)||userId<=0)return res.status(401).json({error:"Authentication required."});
  const credential=createPhoneWorkerCredential(),workerId=crypto.randomUUID();
  const label=typeof req.body?.label==="string"?req.body.label.trim().slice(0,80):"Android local AI";
  let client;
  try{
   client=await pool.connect();
   await client.query("BEGIN");
   // Serialize rotations per account so concurrent registrations cannot leave
   // multiple valid phone credentials behind.
   await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2))",[1414677318,"phone-worker-registration:"+String(userId)]);
   await client.query("UPDATE local_ai_workers SET revoked_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND revoked_at IS NULL",[userId]);
   await client.query("INSERT INTO local_ai_workers(id,user_id,token_hash,label) VALUES($1,$2,$3,$4)",[workerId,userId,credential.tokenHash,label||"Android local AI"]);
   await client.query("COMMIT");
   return res.status(201).json({workerId,token:credential.token,pollIntervalMs:10000,leaseSeconds:LEASE_SECONDS,warning:"Save this token securely; it is shown only once."});
  }catch{
   if(client)await client.query("ROLLBACK").catch(()=>{});
   return res.status(500).json({error:"Could not register local worker."});
  }finally{client?.release();}
 });
 router.get("/status",authenticateToken,async(req,res)=>{
  const userId=Number(req.user?.id??req.user?.userId);
  if(!Number.isSafeInteger(userId)||userId<=0)return res.status(401).json({error:"Authentication required."});
  try{
   const q=await pool.query("SELECT id,label,last_seen_at,created_at FROM local_ai_workers WHERE user_id=$1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 5",[userId]);
   const workers=(q.rows||[]).map(worker=>({...worker,online:Boolean(worker.last_seen_at&&Date.now()-new Date(worker.last_seen_at).getTime()<90000)}));
   return res.json({workers,online:workers.some(worker=>worker.online)});
  }catch{return res.status(503).json({error:"Could not read worker status."});}
 });
 router.post("/enqueue",authenticateToken,async(req,res)=>{
  const userId=Number(req.user?.id??req.user?.userId);
  const task=typeof req.body?.task==="string"?req.body.task.trim():"";
  if(!Number.isSafeInteger(userId)||userId<=0)return res.status(401).json({error:"Authentication required."});
  if(!task||Buffer.byteLength(task,"utf8")>12000)return res.status(400).json({error:"Task must contain 1 to 12000 UTF-8 bytes."});
  try{
   const q=await pool.query("INSERT INTO tasks(user_id,task,status,priority,max_attempts,metadata,progress_message) VALUES($1,$2,'WAITING_FOR_TOOL',1,3,$3::jsonb,'Queued for Android local AI worker.') RETURNING id,status,created_at",[userId,task,JSON.stringify({executionTarget:"android-local-worker",provider:"nkwasibwe-local"})]);
   return res.status(201).json({task:q.rows[0]});
  }catch{return res.status(503).json({error:"Could not enqueue local AI task."});}
 });
 async function authenticateWorker(req,res,next){
  try{
   const token=readBearerCredential(req.headers.authorization);
   if(!token)return res.status(401).json({error:"Invalid worker credential."});
   const digest=crypto.createHash("sha256").update(token,"utf8").digest("hex");
   const found=await pool.query("SELECT id,user_id,token_hash FROM local_ai_workers WHERE token_hash=$1 AND revoked_at IS NULL LIMIT 1",[digest]);
   const worker=found.rows[0];
   if(!worker||!verifyPhoneWorkerCredential(token,worker.token_hash))return res.status(401).json({error:"Invalid worker credential."});
   req.localWorker=worker;
   await pool.query("UPDATE local_ai_workers SET last_seen_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1",[worker.id]);
   return next();
  }catch{return res.status(503).json({error:"Worker authentication unavailable."});}
 }
 router.post("/heartbeat",authenticateWorker,(req,res)=>res.json({ok:true,serverTime:new Date().toISOString(),leaseSeconds:LEASE_SECONDS}));
 router.post("/claim",authenticateWorker,async(req,res)=>{
  let client;
  try{
   client=await pool.connect();
   await client.query("BEGIN");
   await client.query(`UPDATE tasks SET status=CASE WHEN attempts<max_attempts THEN 'WAITING_FOR_TOOL' ELSE 'FAILED' END,worker_id=NULL,locked_at=NULL,progress_message='Phone worker lease expired; returned to queue.',completed_at=CASE WHEN attempts<max_attempts THEN NULL ELSE CURRENT_TIMESTAMP END,updated_at=CURRENT_TIMESTAMP WHERE status='RUNNING' AND worker_id LIKE 'phone:%' AND locked_at<CURRENT_TIMESTAMP-($1::int*INTERVAL '1 second')`,[LEASE_SECONDS]);
   const selected=await client.query(`SELECT id,user_id,task,priority,attempts,max_attempts,metadata FROM tasks WHERE user_id=$1 AND status='WAITING_FOR_TOOL' AND attempts<max_attempts AND (next_run_at IS NULL OR next_run_at<=CURRENT_TIMESTAMP) AND metadata->>'executionTarget'='android-local-worker' ORDER BY priority DESC,created_at ASC FOR UPDATE SKIP LOCKED LIMIT 1`,[req.localWorker.user_id]);
   if(!selected.rows.length){await client.query("COMMIT");return res.json({task:null,retryAfterMs:10000});}
   const task=selected.rows[0],owner="phone:"+req.localWorker.id;
   const updated=await client.query(`UPDATE tasks SET status='RUNNING',worker_id=$2,locked_at=CURRENT_TIMESTAMP,started_at=COALESCE(started_at,CURRENT_TIMESTAMP),attempts=attempts+1,progress=0,progress_message='Claimed by Android local AI worker.',updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING id,task,metadata,attempts`,[task.id,owner]);
   await client.query("COMMIT");return res.json({task:updated.rows[0],leaseSeconds:LEASE_SECONDS});
  }catch{if(client)await client.query("ROLLBACK").catch(()=>{});return res.status(503).json({error:"Could not claim task."});}finally{client?.release();}
 });
 router.post("/:taskId/progress",authenticateWorker,async(req,res)=>{
  const id=Number(req.params.taskId),progress=Number(req.body?.progress),message=typeof req.body?.message==="string"?req.body.message.slice(0,500):"";
  if(!Number.isSafeInteger(id)||id<=0||!Number.isFinite(progress)||progress<0||progress>99)return res.status(400).json({error:"Invalid progress update."});
  try{const q=await pool.query(`UPDATE tasks SET progress=$1,progress_message=$2,locked_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$3 AND user_id=$4 AND worker_id=$5 AND status='RUNNING' RETURNING id`,[progress,message,id,req.localWorker.user_id,"phone:"+req.localWorker.id]);if(!q.rowCount)return res.status(409).json({error:"Task lease is no longer owned by this worker."});return res.json({ok:true});}catch{return res.status(503).json({error:"Could not update progress."});}
 });
 router.post("/:taskId/complete",authenticateWorker,async(req,res)=>{
  const id=Number(req.params.taskId),result=typeof req.body?.result==="string"?req.body.result:"";
  if(!Number.isSafeInteger(id)||id<=0||!result.trim()||Buffer.byteLength(result,"utf8")>MAX_RESULT_BYTES)return res.status(400).json({error:"Invalid or oversized task result."});
  try{const q=await pool.query(`UPDATE tasks SET status='COMPLETED',result=$1,progress=100,progress_message='Completed by Android local AI worker.',completed_at=CURRENT_TIMESTAMP,worker_id=NULL,locked_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=$2 AND user_id=$3 AND worker_id=$4 AND status='RUNNING' RETURNING id,status`,[result,id,req.localWorker.user_id,"phone:"+req.localWorker.id]);if(!q.rowCount)return res.status(409).json({error:"Task lease is no longer owned by this worker."});return res.json({ok:true,task:q.rows[0]});}catch{return res.status(503).json({error:"Could not save task result."});}
 });
 router.post("/:taskId/fail",authenticateWorker,async(req,res)=>{
  const id=Number(req.params.taskId),reason=typeof req.body?.error==="string"?req.body.error.slice(0,1000):"Local worker failed.";
  if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({error:"Invalid task ID."});
  try{const q=await pool.query(`UPDATE tasks SET status=CASE WHEN attempts<max_attempts THEN 'WAITING_FOR_TOOL' ELSE 'FAILED' END,error=$1,progress_message='Android local worker reported a failure.',worker_id=NULL,locked_at=NULL,completed_at=CASE WHEN attempts<max_attempts THEN NULL ELSE CURRENT_TIMESTAMP END,next_run_at=CURRENT_TIMESTAMP+INTERVAL '15 seconds',updated_at=CURRENT_TIMESTAMP WHERE id=$2 AND user_id=$3 AND worker_id=$4 AND status='RUNNING' RETURNING id,status`,[reason,id,req.localWorker.user_id,"phone:"+req.localWorker.id]);if(!q.rowCount)return res.status(409).json({error:"Task lease is no longer owned by this worker."});return res.json({ok:true,task:q.rows[0]});}catch{return res.status(503).json({error:"Could not record task failure."});}
 });
 router.post("/revoke",authenticateWorker,async(req,res)=>{
  try{await pool.query("UPDATE local_ai_workers SET revoked_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1",[req.localWorker.id]);return res.json({ok:true,revoked:true});}catch{return res.status(503).json({error:"Could not revoke worker credential."});}
 });
 return router;
}
module.exports={ensureLocalWorkerSchema,createLocalWorkerRouter};
