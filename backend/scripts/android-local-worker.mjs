#!/usr/bin/env node
"use strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const home=os.homedir();
const configDir=path.join(home,".config","nkwasibwe");
const read=(name)=>fs.readFileSync(path.join(configDir,name),"utf8").trim();
const apiBase=read("worker-api-base-url").replace(/\/$/,"");
const workerToken=read("phone-worker.token");
const localKey=read("local-ai.key");
const model=process.env.NKWASIBWE_LOCAL_MODEL||"nkwasibwe-local";
const pollMs=10000;
let stopping=false,activeTask=null,backoffMs=2000;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const headers=token=>({"authorization":"Bearer "+token,"content-type":"application/json"});
async function request(url,token,body,timeoutMs=30000){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  const response=await fetch(url,{method:"POST",headers:headers(token),body:JSON.stringify(body),signal:controller.signal});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error("HTTP "+response.status+" "+String(data.error||"request failed").slice(0,180));
  return data;
 }finally{clearTimeout(timer);}
}
async function heartbeat(){
 while(!stopping){
  await sleep(30000);
  if(stopping)break;
  try{
   await request(apiBase+"/api/local-workers/heartbeat",workerToken,{});
   if(activeTask)await request(apiBase+"/api/local-workers/"+activeTask.id+"/progress",workerToken,{progress:Math.min(95,Number(activeTask.progress||1)),message:"Android local AI is working; lease renewed."});
  }catch(error){console.error("[worker] heartbeat:",error.message);}
 }
}
async function infer(task){
 let payload=null;
 try{payload=JSON.parse(String(task.task||""));}catch{}
 const messages=Array.isArray(payload?.messages)&&payload.messages.length
  ?payload.messages
  :[{role:"system",content:"You are Nkwasibwe IRHCF's local task worker. Complete the user's task carefully. Do not claim external actions, deployments, file changes, or tests were performed unless verified."},{role:"user",content:String(task.task)}];
 const requested=Number(payload?.maxTokens||task.metadata?.maxTokens||600);
 const maxTokens=Math.max(64,Math.min(700,Math.trunc(requested)||600));
 const response=await fetch("http://127.0.0.1:8080/v1/chat/completions",{method:"POST",headers:headers(localKey),body:JSON.stringify({model,messages,temperature:0.2,max_tokens:maxTokens}),signal:AbortSignal.timeout(180000)});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error("Local model HTTP "+response.status);
 const result=data.choices?.[0]?.message?.content;
 if(typeof result!=="string"||!result.trim())throw new Error("Local model returned an empty response.");
 return result.trim();
}
async function main(){
 console.log("[worker] started; polling Render API. Network errors trigger automatic reconnect.");
 heartbeat().catch(error=>console.error("[worker] heartbeat loop stopped:",error.message));
 while(!stopping){
  try{
   const claimed=await request(apiBase+"/api/local-workers/claim",workerToken,{});
   backoffMs=2000;
   if(!claimed.task){await sleep(Math.max(3000,Math.min(30000,Number(claimed.retryAfterMs)||pollMs)));continue;}
   activeTask={...claimed.task,progress:5};
   console.log("[worker] claimed task",activeTask.id);
   try{
    await request(apiBase+"/api/local-workers/"+activeTask.id+"/progress",workerToken,{progress:5,message:"Local model started."});
    const result=await infer(activeTask);
    await request(apiBase+"/api/local-workers/"+activeTask.id+"/complete",workerToken,{result},30000);
    console.log("[worker] completed task",activeTask.id);
   }catch(error){
    console.error("[worker] task failed:",error.message);
    try{await request(apiBase+"/api/local-workers/"+activeTask.id+"/fail",workerToken,{error:error.message},15000);}catch(reportError){console.error("[worker] could not report failure:",reportError.message);}
   }finally{activeTask=null;}
  }catch(error){
   console.error("[worker] API/network unavailable; retrying:",error.message);
   await sleep(backoffMs);
   backoffMs=Math.min(60000,Math.round(backoffMs*1.8));
  }
 }
}
process.on("SIGINT",()=>{stopping=true;});
process.on("SIGTERM",()=>{stopping=true;});
main().catch(error=>{console.error(error);process.exitCode=1;});
