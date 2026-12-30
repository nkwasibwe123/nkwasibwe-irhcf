"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetPostgresQueue } = require("./n-internet-postgres-queue");

function fakePool() {
  const rows = new Map();
  const keyIndex = new Map();
  const calls = [];
  async function query(sql, values = []) {
    calls.push(sql.trim().replace(/\\s+/g," "));
    if (sql.includes("INSERT INTO n_internet_sync_queue")) {
      const [id,owner,key,type,payload,hash] = values;
      const index = owner + ":" + key;
      if (keyIndex.has(index)) return { rows:[] };
      const row = { item_id:id,owner_id:owner,idempotency_key:key,operation_type:type,payload:JSON.parse(payload),payload_sha256:hash,state:"pending",attempts:0,created_at:new Date(),next_attempt_at:new Date(0),lease_until:null,lease_token:null };
      rows.set(id,row); keyIndex.set(index,id);
      return { rows:[{ item_id:id,state:"pending" }] };
    }
    if (sql.includes("SELECT item_id,operation_type,payload_sha256,state FROM n_internet_sync_queue")) {
      const row=rows.get(keyIndex.get(values[0]+":"+values[1]));
      return { rows:row?[{item_id:row.item_id,operation_type:row.operation_type,payload_sha256:row.payload_sha256,state:row.state}]:[] };
    }
    if (sql.includes("SELECT item_id,operation_type,idempotency_key,payload,attempts,state FROM n_internet_sync_queue")) {
      const now=Date.now(), owner=values[0], limit=values[1];
      const found=[...rows.values()].filter(r=>r.owner_id===owner&&((r.state==="pending"&&r.next_attempt_at.getTime()<=now)||(r.state==="leased"&&r.lease_until&&r.lease_until.getTime()<=now))).sort((a,b)=>a.created_at-b.created_at).slice(0,limit);
      return { rows:found.map(r=>({item_id:r.item_id,operation_type:r.operation_type,idempotency_key:r.idempotency_key,payload:r.payload,attempts:r.attempts,state:r.state})) };
    }
    if (sql.includes("SET state='dead'")) {
      const r=rows.get(values[0]);r.state="dead";r.attempts=Number(values[2]);r.lease_token=null;r.lease_until=null;return {rows:[]};
    }
    if (sql.includes("SET state='leased'")) {
      const r=rows.get(values[0]); r.state="leased"; r.attempts=Number(values[4]); r.lease_token=values[2]; r.lease_until=new Date(Date.now()+Number(values[3])); return {rows:[{lease_until:r.lease_until}]};
    }
    if (sql.includes("SET state='done'")) {
      const r=rows.get(values[0]); if(!r||r.owner_id!==values[1]||r.state!=="leased"||r.lease_token!==values[2]||r.lease_until<=new Date()) return {rows:[]};
      r.state="done";r.payload={};r.lease_token=null;r.lease_until=null;return {rows:[{item_id:r.item_id}]};
    }
    if (sql.includes("SELECT attempts FROM n_internet_sync_queue")) {
      const r=rows.get(values[0]); return {rows:r&&r.owner_id===values[1]&&r.state==="leased"&&r.lease_token===values[2]&&r.lease_until>new Date()?[{attempts:r.attempts}]:[]};
    }
    if (sql.includes("SET state=$4")) {
      const r=rows.get(values[0]);r.state=values[3];r.attempts=values[4];r.next_attempt_at=new Date(Date.now()+Number(values[5]));r.lease_token=null;r.lease_until=null;r.last_error_code=values[6];return {rows:[]};
    }
    if (sql.includes("SET state='conflict'")) {
      const r=rows.get(values[0]);if(!r||r.owner_id!==values[1]||r.state!=="leased"||r.lease_token!==values[2])return {rows:[]};
      r.state="conflict";r.conflict=JSON.parse(values[3]);r.lease_token=null;r.lease_until=null;return {rows:[{item_id:r.item_id}]};
    }
    if (sql.includes("SET state=$3")) {
      const r=rows.get(values[0]);if(!r||r.owner_id!==values[1]||r.state!=="conflict")return {rows:[]};
      r.state=values[2];r.conflict=null;if(r.state==="pending")r.attempts=0;return {rows:[{item_id:r.item_id}]};
    }
    if (sql.includes("GROUP BY state")) {
      const own=[...rows.values()].filter(r=>r.owner_id===values[0]);
      const groups=new Map();
      for(const r of own){const g=groups.get(r.state)||{state:r.state,count:0,payload_bytes:0};g.count++;g.payload_bytes+=Buffer.byteLength(JSON.stringify(r.payload));groups.set(r.state,g);}
      return {rows:[...groups.values()]};
    }
    return {rows:[]};
  }
  return {
    rows,calls,query,
    async connect(){return {query,release(){}}}
  };
}

test("PostgreSQL queue persists idempotently and fences stale leases", async () => {
  const pool=fakePool();
  const queue=createNInternetPostgresQueue(pool,{ownerId:"owner-1"});
  const first=await queue.enqueue({idempotencyKey:"message:000001",type:"message.send",payload:{text:"hello"}});
  const duplicate=await queue.enqueue({idempotencyKey:"message:000001",type:"message.send",payload:{text:"hello"}});
  assert.equal(duplicate.id,first.id);
  assert.equal(duplicate.duplicate,true);
  const lease=(await queue.claim())[0];
  assert.equal(lease.id,first.id);
  assert.equal(await queue.acknowledge(first.id,"bad-token"),false);
  assert.equal(await queue.acknowledge(first.id,lease.leaseToken),true);
  assert.equal((await queue.status()).counts.done,1);
  assert.equal(pool.calls.some(sql=>sql.includes("FOR UPDATE SKIP LOCKED")),true);
});

test("PostgreSQL queue rejects idempotency conflicts and holds sync conflicts", async () => {
  const queue=createNInternetPostgresQueue(fakePool(),{ownerId:"owner-2"});
  const item=await queue.enqueue({idempotencyKey:"profile:000001",type:"profile.sync",payload:{name:"A"}});
  await assert.rejects(()=>queue.enqueue({idempotencyKey:"profile:000001",type:"profile.sync",payload:{name:"B"}}),{code:"N_INTERNET_IDEMPOTENCY_CONFLICT"});
  const lease=(await queue.claim())[0];
  assert.equal(await queue.markConflict(item.id,{code:"VERSION_MISMATCH",serverVersion:"v2"},lease.leaseToken),true);
  assert.equal((await queue.status()).counts.conflict,1);
  assert.equal(await queue.resolveConflict(item.id,{action:"retry"}),true);
  assert.equal((await queue.status()).counts.pending,1);
});

test("expired PostgreSQL leases are reclaimed with a new fencing token and bounded attempts", async () => {
  const pool=fakePool();
  const queue=createNInternetPostgresQueue(pool,{ownerId:"owner-4",maxAttempts:2});
  const item=await queue.enqueue({idempotencyKey:"lease:0000002",type:"sync.push",payload:{x:1}});
  const first=(await queue.claim())[0];
  pool.rows.get(item.id).lease_until=new Date(Date.now()-1);
  const second=(await queue.claim())[0];
  assert.equal(second.id,item.id);
  assert.notEqual(second.leaseToken,first.leaseToken);
  assert.equal(second.attempts,1);
});

test("expired PostgreSQL lease is dead-lettered at the retry limit", async () => {
  const pool=fakePool();
  const queue=createNInternetPostgresQueue(pool,{ownerId:"owner-5",maxAttempts:1});
  const item=await queue.enqueue({idempotencyKey:"lease:0000003",type:"sync.push",payload:{x:1}});
  await queue.claim();
  pool.rows.get(item.id).lease_until=new Date(Date.now()-1);
  assert.deepEqual(await queue.claim(),[]);
  assert.equal((await queue.status()).counts.dead,1);
});

test("PostgreSQL queue validates payload, owner, and retry configuration", () => {
  const pool=fakePool();
  assert.throws(()=>createNInternetPostgresQueue(pool,{}),TypeError);
  assert.throws(()=>createNInternetPostgresQueue(pool,{ownerId:"owner",maxAttempts:0}),RangeError);
  const queue=createNInternetPostgresQueue(pool,{ownerId:"owner-3",maxPayloadBytes:4});
  return assert.rejects(()=>queue.enqueue({idempotencyKey:"payload:0001",type:"sync.push",payload:{long:"value"}}),RangeError);
});
