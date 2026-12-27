"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createPostgresStateRepository}=require("./hand-of-god-postgres-state-repository");

function fakePool(){
 const snapshots=new Map(),events=[];
 let transaction=null;
 function key(type,id){return type+":"+id;}
 function run(sql,p=[]){
  if(sql==="BEGIN"){transaction={snapshots:new Map(snapshots),events:events.slice()};return {rows:[]};}
  if(sql==="COMMIT"){transaction=null;return {rows:[]};}
  if(sql==="ROLLBACK"){
   if(transaction){snapshots.clear();for(const [k,v] of transaction.snapshots)snapshots.set(k,v);events.splice(0,events.length,...transaction.events);transaction=null;}
   return {rows:[]};
  }
  if(/SELECT pg_advisory_xact_lock/.test(sql)||/CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS/.test(sql))return {rows:[]};
  if(/SELECT revision FROM hand_of_god_state_snapshots/.test(sql)){const row=snapshots.get(key(p[0],p[1]));return {rows:row?[{revision:row.revision}]:[]};}
  if(/INSERT INTO hand_of_god_state_snapshots/.test(sql)){
   const row={aggregate_type:p[0],aggregate_id:p[1],revision:p[2],schema_version:p[3],snapshot:JSON.parse(p[4]),snapshot_hash:p[5],updated_by:p[6],updated_at:new Date().toISOString()};
   snapshots.set(key(p[0],p[1]),row);return {rows:[]};
  }
  if(/INSERT INTO hand_of_god_state_events/.test(sql)){events.push({event_id:events.length+1,aggregate_type:p[0],aggregate_id:p[1],revision:p[2],event_type:p[3],actor_id:p[4],details:JSON.parse(p[5])});return {rows:[]};}
  throw new Error("Unexpected SQL "+sql.slice(0,100));
 }
 return {
  async connect(){return {query:async(sql,p)=>run(sql,p),release(){}}},
  async query(sql,p=[]){
   if(/SELECT aggregate_type,aggregate_id,revision/.test(sql)){const row=snapshots.get(key(p[0],p[1]));return {rows:row?[row]:[]};}
   if(/SELECT event_id,aggregate_type/.test(sql))return {rows:events.filter(e=>e.aggregate_type===p[0]&&e.aggregate_id===p[1]&&e.revision>p[2])};
   if(/FROM hand_of_god_state_snapshots/.test(sql)&&/ORDER BY aggregate_id ASC LIMIT/.test(sql)){
    return {rows:[...snapshots.values()].filter(row=>row.aggregate_type===p[0]&&(!p[1]||row.aggregate_id>p[1])).sort((a,b)=>a.aggregate_id.localeCompare(b.aggregate_id)).slice(0,p[2])};
   }
   throw new Error("Unexpected pool SQL "+sql.slice(0,100));
  },
  snapshots,events
 };
}
test("saves, loads and versions snapshots with durable event rows",async()=>{
 const pool=fakePool(),repo=createPostgresStateRepository(pool);
 assert.equal(await repo.load("parallel_plan","plan-1"),null);
 const first=await repo.save({aggregateType:"parallel_plan",aggregateId:"plan-1",snapshot:{state:"planned",parts:[{id:"a"}]},eventType:"plan_created"},"owner-1");
 assert.equal(first.revision,1);
 const loaded=await repo.load("parallel_plan","plan-1");
 assert.equal(loaded.snapshot.state,"planned");
 assert.equal(loaded.snapshot_hash,first.snapshotHash);
 const second=await repo.save({aggregateType:"parallel_plan",aggregateId:"plan-1",expectedRevision:1,snapshot:{state:"running"}}, "owner-1");
 assert.equal(second.revision,2);
 assert.deepEqual((await repo.listEvents("parallel_plan","plan-1")).map(e=>e.revision),[1,2]);
});
test("snapshot hashes are independent of JavaScript object key insertion order",async()=>{
 const pool=fakePool(),repo=createPostgresStateRepository(pool);
 const first=await repo.save({aggregateType:"department_runtime",aggregateId:"dept-hash",snapshot:{z:1,a:{y:2,b:3}}},"owner-1");
 const second=await repo.save({aggregateType:"department_runtime",aggregateId:"dept-hash-2",snapshot:{a:{b:3,y:2},z:1}},"owner-1");
 assert.equal(first.snapshotHash,second.snapshotHash);
});
test("rejects stale writes and unsupported aggregate types",async()=>{
 const repo=createPostgresStateRepository(fakePool());
 await repo.save({aggregateType:"collaboration_runtime",aggregateId:"collab-1",snapshot:{tasks:[]}},"owner-1");
 await assert.rejects(repo.save({aggregateType:"collaboration_runtime",aggregateId:"collab-1",expectedRevision:0,snapshot:{tasks:[1]}},"owner-1"),e=>e.code==="STATE_REVISION_CONFLICT"&&e.actualRevision===1);
 await assert.rejects(repo.load("arbitrary","x"),/Unsupported/);
});
test("rejects cycles, unsafe values, oversized and non-plain snapshots",async()=>{
 const repo=createPostgresStateRepository(fakePool());
 const cycle={};cycle.self=cycle;
 await assert.rejects(repo.save({aggregateType:"department_runtime",aggregateId:"dept-1",snapshot:cycle},"owner-1"),/cycle/);
 await assert.rejects(repo.save({aggregateType:"department_runtime",aggregateId:"dept-1",snapshot:{bad:NaN}},"owner-1"),/non-finite/);
 await assert.rejects(repo.save({aggregateType:"department_runtime",aggregateId:"dept-1",snapshot:{date:new Date()}},"owner-1"),/plain objects/);
 await assert.rejects(repo.save({aggregateType:"department_runtime",aggregateId:"dept-1",snapshot:{data:"x".repeat(2*1024*1024)}},"owner-1"),/2 MiB/);
});
test("refuses snapshots with unsupported schema versions",async()=>{
 const pool=fakePool(),writer=createPostgresStateRepository(pool,{schemaVersion:1});
 await writer.save({aggregateType:"workforce_registry",aggregateId:"workforce-1",snapshot:{agents:[]}},"owner-1");
 const reader=createPostgresStateRepository(pool,{schemaVersion:2});
 await assert.rejects(reader.load("workforce_registry","workforce-1"),/schema version/);
});


test("saveMany commits multiple aggregate snapshots and event rows atomically",async()=>{
 const pool=fakePool(),repo=createPostgresStateRepository(pool);
 const results=await repo.saveMany([
  {aggregateType:"workforce_registry",aggregateId:"wf-atomic",snapshot:{registry:{agents:[],assignments:[]}},eventType:"workforce_changed"},
  {aggregateType:"collaboration_runtime",aggregateId:"co-atomic",snapshot:{runtime:{tasks:[],audit:[]}},eventType:"collaboration_changed"}
 ],"owner-atomic");
 assert.equal(results.length,2);
 assert.deepEqual(results.map(item=>item.revision),[1,1]);
 assert.equal((await repo.load("workforce_registry","wf-atomic")).revision,1);
 assert.equal((await repo.load("collaboration_runtime","co-atomic")).revision,1);
});

test("saveMany rolls back every aggregate when any expected revision is stale",async()=>{
 const pool=fakePool(),repo=createPostgresStateRepository(pool);
 await repo.save({aggregateType:"workforce_registry",aggregateId:"wf-rollback",snapshot:{revision:1}},"owner-atomic");
 await assert.rejects(repo.saveMany([
  {aggregateType:"workforce_registry",aggregateId:"wf-rollback",expectedRevision:1,snapshot:{revision:2}},
  {aggregateType:"collaboration_runtime",aggregateId:"co-rollback",expectedRevision:7,snapshot:{revision:8}}
 ],"owner-atomic"),error=>error.code==="STATE_REVISION_CONFLICT"&&error.aggregateId==="co-rollback");
 assert.equal((await repo.load("workforce_registry","wf-rollback")).revision,1);
 assert.equal(await repo.load("collaboration_runtime","co-rollback"),null);
 assert.equal(pool.events.length,1);
});

test("saveMany rejects duplicate aggregate identities before opening a transaction",async()=>{
 const pool=fakePool(),repo=createPostgresStateRepository(pool);
 await assert.rejects(repo.saveMany([
  {aggregateType:"department_runtime",aggregateId:"duplicate",snapshot:{a:1}},
  {aggregateType:"department_runtime",aggregateId:"duplicate",snapshot:{a:2}}
 ],"owner-atomic"),/duplicate aggregate identities/);
 assert.equal(pool.snapshots.size,0);
});


test("lists aggregates in stable pages and validates snapshot integrity",async()=>{
 const pool=fakePool(),repo=createPostgresStateRepository(pool);
 for(const id of ["plan-b","plan-a","plan-c"]){
  await repo.save({aggregateType:"parallel_plan",aggregateId:id,snapshot:{id}}, "owner-1");
 }
 const first=await repo.listAggregates("parallel_plan",{limit:2});
 assert.deepEqual(first.map(row=>row.aggregate_id),["plan-a","plan-b"]);
 const second=await repo.listAggregates("parallel_plan",{limit:2,afterAggregateId:"plan-b"});
 assert.deepEqual(second.map(row=>row.aggregate_id),["plan-c"]);
 await assert.rejects(repo.listAggregates("parallel_plan",{limit:501}),/1 to 500/);
});
