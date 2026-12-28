"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createDurableRuntime}=require("./hand-of-god-durable-runtime");

function memoryRepository(){
 const rows=new Map(),events=[];
 let failNext=false;
 return {
  rows,events,
  failNextSave(){failNext=true;},
  async load(type,id){const row=rows.get(type+":"+id);return row?{...row}:null;},
  async save(input,actor){
   if(failNext){failNext=false;throw new Error("database unavailable");}
   const key=input.aggregateType+":"+input.aggregateId,old=rows.get(key),actual=old?old.revision:0;
   if(actual!==input.expectedRevision){const e=new Error("revision conflict");e.code="STATE_REVISION_CONFLICT";throw e;}
   const row={aggregateType:input.aggregateType,aggregateId:input.aggregateId,revision:actual+1,snapshot:structuredClone(input.snapshot),updatedBy:actor};
   rows.set(key,row);events.push({eventType:input.eventType,actor,revision:row.revision});return row;
  }
 };
}
function runtimeFactory(snapshot){
 let count=snapshot?snapshot.count:0;
 return {
  increment(amount=1){count+=amount;return count;},
  read(){return count;},
  export(){return {count};}
 };
}
const base=repo=>createDurableRuntime({
 repository:repo,aggregateType:"parallel_plan",aggregateId:"plan-1",
 runtimeFactory,restore:async snapshot=>runtimeFactory(snapshot),
 serialize:async runtime=>runtime.export(),
 mutatingMethods:["increment"],actorIdProvider:()=> "owner-1"
});
test("initializes, persists each mutation before resolving and restores after restart",async()=>{
 const repo=memoryRepository(),first=base(repo);
 await first.initialize();
 assert.equal(await first.increment(2),2);
 assert.equal(await first.increment(3),5);
 assert.equal(first.getStatus().revision,2);
 const restarted=base(repo);
 assert.deepEqual(await restarted.initialize(),{initialized:true,revision:2,restored:true});
 assert.equal(await restarted.read(),5);
});
test("serializes concurrent mutations and assigns monotonically increasing revisions",async()=>{
 const repo=memoryRepository(),runtime=base(repo);
 await runtime.initialize();
 const values=await Promise.all(Array.from({length:25},()=>runtime.increment()));
 assert.equal(values.length,25);
 assert.equal(await runtime.read(),25);
 assert.equal(runtime.getStatus().revision,25);
 assert.deepEqual(repo.events.map(e=>e.revision),Array.from({length:25},(_,i)=>i+1));
});
test("quarantines after persistence failure and rebuilds from last committed snapshot",async()=>{
 const repo=memoryRepository(),runtime=base(repo);
 await runtime.initialize();
 await runtime.increment(4);
 repo.failNextSave();
 await assert.rejects(runtime.increment(100),/database unavailable/);
 assert.equal(runtime.getStatus().quarantined,false);
 assert.equal(await runtime.read(),4);
 assert.equal(runtime.getStatus().revision,1);
});
test("fails closed if recovery itself fails",async()=>{
 const repo=memoryRepository(),runtime=createDurableRuntime({
  repository:repo,aggregateType:"parallel_plan",aggregateId:"plan-fail",
  runtimeFactory,restore:async()=>{throw new Error("corrupt snapshot");},
  serialize:async r=>r.export(),mutatingMethods:["increment"],actorIdProvider:()=>"owner-1"
 });
 await runtime.initialize();
 await runtime.increment(1); // Persist a snapshot so recovery must exercise the failing restore callback.
 repo.failNextSave();
 await assert.rejects(runtime.increment(),/database unavailable/);
 assert.equal(runtime.getStatus().quarantined,true);
 await assert.rejects(runtime.increment(),/quarantined/);
});
test("requires explicit mutator allowlist and authenticated actor provider",()=>{
 const repo=memoryRepository();
 assert.throws(()=>createDurableRuntime({repository:repo,aggregateType:"parallel_plan",aggregateId:"x",runtimeFactory,restore:async s=>runtimeFactory(s),serialize:async r=>r.export()}),/actorIdProvider/);
 assert.throws(()=>createDurableRuntime({repository:repo,aggregateType:"parallel_plan",aggregateId:"x",runtimeFactory,restore:async s=>runtimeFactory(s),serialize:async r=>r.export(),actorIdProvider:()=>"owner"}),/mutatingMethods/);
});
