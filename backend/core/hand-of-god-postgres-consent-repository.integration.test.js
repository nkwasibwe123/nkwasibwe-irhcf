"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const { randomUUID } = require("node:crypto");
const { createPostgresConsentRepository } = require("./hand-of-god-postgres-consent-repository");

test("PostgreSQL persists owner grants, authorization decisions and revocation", { skip: !process.env.DATABASE_URL }, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const suffix = randomUUID().replace(/-/g,"").slice(0,12);
  const ownerId = "owner-"+suffix, grantId = "grant-"+suffix;
  const repo = createPostgresConsentRepository(pool,{ownerId});
  try {
    const grant = await repo.issueGrant({
      grantId, requesterId:"agent-"+suffix, resource:"github_repo",
      actions:["read"], scopes:["selected_project"], targetIds:["repo-"+suffix],
      expiresAt:new Date(Date.now()+60*60*1000).toISOString()
    },ownerId);
    assert.equal(grant.state,"active");
    assert.equal((await repo.authorize({grantId,requesterId:"agent-"+suffix,resource:"github_repo",action:"read",scope:"selected_project",targetId:"repo-"+suffix})).allowed,true);
    assert.equal(await repo.revokeGrant(grantId,ownerId,"integration test"),true);
    assert.equal((await repo.authorize({grantId,requesterId:"agent-"+suffix,resource:"github_repo",action:"read",scope:"selected_project",targetId:"repo-"+suffix})).reason,"grant_not_active");
    const events=await repo.listEvents(grantId);
    assert.deepEqual(events.map(event=>event.event_type),["grant_issued","authorization_granted","grant_revoked","authorization_denied"]);
  } finally {
    await pool.query("DELETE FROM hand_of_god_consent_events WHERE grant_id=$1",[grantId]);
    await pool.query("DELETE FROM hand_of_god_consent_grants WHERE grant_id=$1",[grantId]);
    await pool.end();
  }
});
