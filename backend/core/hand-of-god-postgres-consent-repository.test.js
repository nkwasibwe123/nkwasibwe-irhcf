"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPostgresConsentRepository } = require("./hand-of-god-postgres-consent-repository");

function fakePool() {
  const grants = new Map(), events = [];
  const pool = {
    async connect() {
      return {
        async query(sql, params = []) {
          if (/INSERT INTO hand_of_god_consent_grants/.test(sql)) {
            if (grants.has(params[0])) { const e=new Error("duplicate");e.code="23505";throw e; }
            const row={grant_id:params[0],requester_id:params[1],resource:params[2],actions:JSON.parse(params[3]),scopes:JSON.parse(params[4]),target_ids:JSON.parse(params[5]),approved_by:params[6],created_at:params[7],expires_at:params[8],state:"active"};
            grants.set(row.grant_id,row);return {rows:[row]};
          }
          if (/INSERT INTO hand_of_god_consent_events/.test(sql)) {
            events.push({event_id:events.length+1,grant_id:params[0],actor_id:params[1],event_type:params[2],details:JSON.parse(params[4])});return {rows:[]};
          }
          if (/SELECT state FROM hand_of_god_consent_grants/.test(sql)) return {rows:grants.has(params[0])?[{state:grants.get(params[0]).state}]:[]};
          if (/SELECT \* FROM hand_of_god_consent_grants WHERE/.test(sql)) return {rows:grants.has(params[0])?[grants.get(params[0])]:[]};
          if (/UPDATE hand_of_god_consent_grants SET state='revoked'/.test(sql)) {Object.assign(grants.get(params[0]),{state:"revoked",revoked_at:params[1],revoked_reason:params[2]});return {rows:[]};}
          if (/UPDATE hand_of_god_consent_grants SET state='expired'/.test(sql)) {grants.get(params[0]).state="expired";return {rows:[]};}
          if (/SELECT pg_advisory_xact_lock|^(BEGIN|COMMIT|ROLLBACK)$|CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS|CREATE OR REPLACE FUNCTION|DO \\$\\$/.test(sql.trim())) return {rows:[]};
          if (/SELECT event_id,grant_id/.test(sql)) {
            const selected = events.filter(e => e.grant_id === params[0]);
            if (/ORDER BY event_id DESC/.test(sql)) return {rows:selected.sort((a,b)=>b.event_id-a.event_id).slice(0,params[1])};
            return {rows:selected.filter(e=>e.event_id>params[1]).sort((a,b)=>a.event_id-b.event_id).slice(0,params[2])};
          }
          throw new Error("Unexpected SQL: "+sql.slice(0,100));
        },
        release() {}
      };
    },
    async query(sql,params=[]) {
      if (/SELECT \* FROM hand_of_god_consent_grants WHERE/.test(sql)) return {rows:grants.has(params[0])?[grants.get(params[0])]:[]};
      if (/SELECT \* FROM hand_of_god_consent_grants ORDER/.test(sql)) return {rows:[...grants.values()]};
      if (/SELECT event_id,grant_id/.test(sql)) {
        const selected=events.filter(e=>e.grant_id===params[0]);
        if (/ORDER BY event_id DESC/.test(sql)) return {rows:selected.sort((a,b)=>b.event_id-a.event_id).slice(0,params[1])};
        return {rows:selected.filter(e=>e.event_id>params[1]).sort((a,b)=>a.event_id-b.event_id).slice(0,params[2])};
      }
      throw new Error("Unexpected pool SQL: "+sql);
    }
  };
  return pool;
}
function grantInput(overrides={}) {
  return {grantId:"grant-1",requesterId:"agent-1",resource:"github_repo",actions:["read","run_authorized_test"],scopes:["selected_project"],targetIds:["repo-1"],expiresAt:"2026-01-01T01:00:00.000Z",...overrides};
}
test("requires a configured owner and authenticated owner actor",async()=>{
  assert.throws(()=>createPostgresConsentRepository(fakePool()),/ownerId/);
  const repo=createPostgresConsentRepository(fakePool(),{ownerId:"owner-1"});
  await assert.rejects(repo.issueGrant(grantInput(),"agent-1"),/authenticated owner/);
});
test("persists a narrow grant and records owner issuance",async()=>{
  const pool=fakePool(),repo=createPostgresConsentRepository(pool,{ownerId:"owner-1",now:()=>new Date("2026-01-01T00:00:00Z")});
  const grant=await repo.issueGrant(grantInput(),"owner-1");
  assert.equal(grant.grant_id,"grant-1");
  assert.equal(grant.state,"active");
  const events=await repo.listEvents("grant-1");
  assert.equal(events[0].event_type,"grant_issued");
  assert.equal(events[0].actor_id,"owner-1");
});
test("authorization checks actor, resource, action, target and writes decisions",async()=>{
  const repo=createPostgresConsentRepository(fakePool(),{ownerId:"owner-1",now:()=>new Date("2026-01-01T00:00:00Z")});
  await repo.issueGrant(grantInput(),"owner-1");
  assert.equal((await repo.authorize({grantId:"grant-1",requesterId:"agent-1",resource:"github_repo",action:"read",scope:"selected_project",targetId:"repo-1"})).allowed,true);
  assert.deepEqual(await repo.authorize({grantId:"grant-1",requesterId:"agent-2",resource:"github_repo",action:"read",scope:"selected_project",targetId:"repo-1"}),{allowed:false,reason:"scope_mismatch"});
  assert.equal((await repo.listEvents("grant-1")).filter(e=>e.event_type==="authorization_denied").length,1);
});
test("owner revocation is durable and immediately denies later authorization",async()=>{
  const repo=createPostgresConsentRepository(fakePool(),{ownerId:"owner-1",now:()=>new Date("2026-01-01T00:00:00Z")});
  await repo.issueGrant(grantInput(),"owner-1");
  await assert.rejects(repo.revokeGrant("grant-1","agent-1"),/authenticated owner/);
  assert.equal(await repo.revokeGrant("grant-1","owner-1","withdrawn"),true);
  assert.equal((await repo.authorize({grantId:"grant-1",requesterId:"agent-1",resource:"github_repo",action:"read",scope:"selected_project",targetId:"repo-1"})).reason,"grant_not_active");
});
test("expires grants and rejects wildcard targets and excessive duration",async()=>{
  let now=new Date("2026-01-01T00:00:00Z");
  const repo=createPostgresConsentRepository(fakePool(),{ownerId:"owner-1",now:()=>now});
  await assert.rejects(repo.issueGrant(grantInput({targetIds:["*"]}),"owner-1"),/valid identifier/);
  await assert.rejects(repo.issueGrant(grantInput({expiresAt:"2026-03-01T00:00:00Z"}),"owner-1"),/maximum duration/);
  await repo.issueGrant(grantInput(),"owner-1");
  now=new Date("2026-01-01T02:00:00Z");
  assert.equal((await repo.authorize({grantId:"grant-1",requesterId:"agent-1",resource:"github_repo",action:"read",scope:"selected_project",targetId:"repo-1"})).reason,"grant_expired");
});

test("authorization denies a scope not explicitly approved by the owner",async()=>{
  const repo=createPostgresConsentRepository(fakePool(),{ownerId:"owner-1",now:()=>new Date("2026-01-01T00:00:00Z")});
  await repo.issueGrant(grantInput(), "owner-1");
  const decision=await repo.authorize({grantId:"grant-1",requesterId:"agent-1",resource:"github_repo",action:"read",scope:"selected_device",targetId:"repo-1"});
  assert.deepEqual(decision,{allowed:false,reason:"scope_mismatch"});
  await assert.rejects(repo.authorize({grantId:"grant-1",requesterId:"agent-1",resource:"github_repo",action:"read",targetId:"repo-1"}),/Unsupported scope value/);
});

test("bounds consent audit event reads and returns recent events newest first",async()=>{
  const repo=createPostgresConsentRepository(fakePool(),{ownerId:"owner-1",now:()=>new Date("2026-01-01T00:00:00Z")});
  await repo.issueGrant(grantInput(),"owner-1");
  await repo.authorize({grantId:"grant-1",requesterId:"agent-1",resource:"github_repo",action:"read",scope:"selected_project",targetId:"repo-1"});
  await repo.authorize({grantId:"grant-1",requesterId:"agent-1",resource:"github_repo",action:"read",scope:"selected_project",targetId:"repo-1"});
  const recent=await repo.listRecentEvents("grant-1",1);
  assert.equal(recent.length,1);
  assert.equal(recent[0].event_type,"authorization_granted");
  const page=await repo.listEvents("grant-1",0,2);
  assert.equal(page.length,2);
  assert.equal(page[0].event_type,"grant_issued");
  assert.equal(page[1].event_type,"authorization_granted");
  await assert.rejects(repo.listRecentEvents("grant-1",101),/between 1 and 100/);
  await assert.rejects(repo.listEvents("grant-1",0,0),/between 1 and 100/);
});
