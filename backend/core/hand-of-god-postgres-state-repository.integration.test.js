"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Pool}=require("pg");
const {randomUUID}=require("node:crypto");
const {createPostgresStateRepository}=require("./hand-of-god-postgres-state-repository");

test("PostgreSQL persists versioned HAND OF GOD snapshots with optimistic concurrency", {skip:!process.env.DATABASE_URL},async()=>{
 const pool=new Pool({connectionString:process.env.DATABASE_URL});
 const aggregateId="parallel-"+randomUUID().replace(/-/g,"").slice(0,16);
 const repo=createPostgresStateRepository(pool);
 try{
  const first=await repo.save({aggregateType:"parallel_plan",aggregateId,snapshot:{state:"planned",parts:[{partId:"p1",state:"ready"}]},eventType:"plan_created"},"integration-owner");
  assert.equal(first.revision,1);
  assert.equal((await repo.load("parallel_plan",aggregateId)).snapshot.state,"planned");
  const second=await repo.save({aggregateType:"parallel_plan",aggregateId,expectedRevision:1,snapshot:{state:"completed",parts:[{partId:"p1",state:"accepted"}]}}, "integration-owner");
  assert.equal(second.revision,2);
  await assert.rejects(repo.save({aggregateType:"parallel_plan",aggregateId,expectedRevision:1,snapshot:{state:"stale"}}, "integration-owner"),e=>e.code==="STATE_REVISION_CONFLICT");
  assert.deepEqual((await repo.listEvents("parallel_plan",aggregateId)).map(e=>Number(e.revision)),[1,2]);
 }finally{
  await pool.query("DELETE FROM hand_of_god_state_events WHERE aggregate_id=$1",[aggregateId]);
  await pool.query("DELETE FROM hand_of_god_state_snapshots WHERE aggregate_id=$1",[aggregateId]);
  await pool.end();
 }
});
