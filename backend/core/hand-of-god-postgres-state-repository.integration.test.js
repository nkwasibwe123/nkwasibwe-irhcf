"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Pool}=require("pg");
const {randomUUID}=require("node:crypto");
const {createPostgresStateRepository}=require("./hand-of-god-postgres-state-repository");

test("PostgreSQL persists versioned HAND OF GOD snapshots with optimistic concurrency", {skip:!process.env.DATABASE_URL},async()=>{
 const pool=new Pool({connectionString:process.env.DATABASE_URL});
 const aggregateId="parallel-"+randomUUID().replace(/-/g,"").slice(0,16);
 const workforceId="wf-"+randomUUID().replace(/-/g,"").slice(0,16);
 const collaborationId="co-"+randomUUID().replace(/-/g,"").slice(0,16);
 const repo=createPostgresStateRepository(pool);
 try{
  const first=await repo.save({aggregateType:"parallel_plan",aggregateId,snapshot:{state:"planned",parts:[{partId:"p1",state:"ready"}]},eventType:"plan_created"},"integration-owner");
  assert.equal(first.revision,1);
  assert.equal((await repo.load("parallel_plan",aggregateId)).snapshot.state,"planned");
  const second=await repo.save({aggregateType:"parallel_plan",aggregateId,expectedRevision:1,snapshot:{state:"completed",parts:[{partId:"p1",state:"accepted"}]}}, "integration-owner");
  assert.equal(second.revision,2);
  await assert.rejects(repo.save({aggregateType:"parallel_plan",aggregateId,expectedRevision:1,snapshot:{state:"stale"}}, "integration-owner"),e=>e.code==="STATE_REVISION_CONFLICT");
  assert.deepEqual((await repo.listEvents("parallel_plan",aggregateId)).map(e=>Number(e.revision)),[1,2]);
  const discovered=await repo.listAggregates("parallel_plan",{limit:10});
  assert.ok(discovered.some(item=>item.aggregate_id===aggregateId&&item.revision===2));
  const committed=await repo.saveMany([
   {aggregateType:"workforce_registry",aggregateId:workforceId,snapshot:{registry:{agents:[],assignments:[]}},eventType:"workforce_changed"},
   {aggregateType:"collaboration_runtime",aggregateId:collaborationId,snapshot:{runtime:{tasks:[],audit:[]}},eventType:"collaboration_changed"}
  ],"integration-owner");
  assert.equal(committed.length,2);
  assert.equal((await repo.load("workforce_registry",workforceId)).revision,1);
  assert.equal((await repo.load("collaboration_runtime",collaborationId)).revision,1);
  await assert.rejects(repo.saveMany([
   {aggregateType:"workforce_registry",aggregateId:workforceId,expectedRevision:1,snapshot:{registry:{agents:[{agentId:"x"}],assignments:[]}}},
   {aggregateType:"collaboration_runtime",aggregateId:collaborationId,expectedRevision:9,snapshot:{runtime:{tasks:[],audit:[]}}}
  ],"integration-owner"),error=>error.code==="STATE_REVISION_CONFLICT");
  assert.equal((await repo.load("workforce_registry",workforceId)).revision,1);
  assert.equal((await repo.load("collaboration_runtime",collaborationId)).revision,1);
 }finally{
  const ids=[aggregateId,workforceId,collaborationId];
  await pool.query("DELETE FROM hand_of_god_state_events WHERE aggregate_id = ANY($1::text[])",[ids]);
  await pool.query("DELETE FROM hand_of_god_state_snapshots WHERE aggregate_id = ANY($1::text[])",[ids]);
  await pool.end();
 }
});
