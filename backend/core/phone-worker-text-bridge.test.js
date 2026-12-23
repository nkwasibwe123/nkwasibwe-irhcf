"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createPhoneWorkerTextGenerator}=require("./phone-worker-text-bridge");

test("phone bridge queues only for authenticated owner and returns worker result",async()=>{
 const calls=[];
 const pool={query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.startsWith("INSERT"))return {rows:[{id:41}]};
  return {rows:[{status:"COMPLETED",result:"{\"ok\":true}"}]};
 }};
 const generate=createPhoneWorkerTextGenerator({pool,pollIntervalMs:1});
 const result=await generate([{role:"user",content:"Build safely"}],{ownerUserId:7,maxTokens:500,lifecycleId:"life-1"});
 assert.equal(result.choices[0].message.content,'{"ok":true}');
 assert.equal(calls[0].params[0],7);
 assert.match(calls[0].params[2],/android-local-worker/);
 assert.match(calls[0].params[1],/chat_completion/);
 assert.equal(calls[1].params[1],7);
});

test("phone bridge rejects requests without an account owner",async()=>{
 const generate=createPhoneWorkerTextGenerator({pool:{query:async()=>{throw new Error("must not query");}}});
 await assert.rejects(generate([{role:"user",content:"x"}],{}),{code:"PHONE_WORKER_OWNER_REQUIRED"});
});

test("phone bridge trims older conversation turns to preserve the newest request",async()=>{
 const calls=[];
 const pool={query:async(sql,params)=>{
  calls.push({sql,params});
  if(sql.startsWith("INSERT"))return {rows:[{id:42}]};
  return {rows:[{status:"COMPLETED",result:"context preserved"}]};
 }};
 const generate=createPhoneWorkerTextGenerator({pool,pollIntervalMs:1});
 const messages=[
  {role:"system",content:"System rules"},
  ...Array.from({length:8},(_,i)=>({role:i%2?"assistant":"user",content:"old turn "+i+" ".repeat(2000)})),
  {role:"user",content:"LATEST USER REQUEST"}
 ];
 const result=await generate(messages,{ownerUserId:2});
 const queued=JSON.parse(calls[0].params[1]);
 assert.equal(queued.messages.at(-1).content,"LATEST USER REQUEST");
 assert.ok(queued.messages.length < messages.length);
 assert.equal(result.choices[0].message.content,"context preserved");
});

test("phone bridge rejects an oversized non-conversational payload",async()=>{
 let queried=false;
 const generate=createPhoneWorkerTextGenerator({pool:{query:async()=>{queried=true;return {rows:[{id:1}]};}}});
 const messages=Array.from({length:16},()=>({role:"system",content:"x".repeat(9000)}));
 await assert.rejects(generate(messages,{ownerUserId:2}),{code:"PHONE_WORKER_PROMPT_TOO_LARGE"});
 assert.equal(queried,false);
});

test("phone bridge reports bounded wait timeout without losing queued work",async()=>{
 let now=0,inserted=false;
 const pool={query:async(sql)=>{if(sql.startsWith("INSERT")){inserted=true;return {rows:[{id:9}]};}return {rows:[{status:"WAITING_FOR_TOOL"}]};}};
 const generate=createPhoneWorkerTextGenerator({pool,timeoutMs:10,pollIntervalMs:5,clock:()=>now,sleep:async ms=>{now+=ms;}});
 await assert.rejects(generate([{role:"user",content:"wait"}],{ownerUserId:3}),{code:"PHONE_WORKER_TIMEOUT"});
 assert.equal(inserted,true);
});
