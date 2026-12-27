"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {Pool}=require("pg");
const {createSovereignControlService,ensureSovereignControlSchema}=require("./sovereign-control-service");
const databaseUrl=process.env.DATABASE_URL;
test("PostgreSQL connected-system control stores encrypted credentials, enforces approval and idempotency",{skip:!databaseUrl},async()=>{
  const pool=new Pool({connectionString:databaseUrl});
  const email="control-test-"+crypto.randomUUID()+"@example.invalid";
  const oldKey=process.env.IRHCF_CREDENTIALS_KEY;
  process.env.IRHCF_CREDENTIALS_KEY="integration-test-key-"+crypto.randomUUID();
  let userId,providerWrites=0;
  const fetchImpl=async(url,options={})=>{
    if(url.endsWith("/user"))return response({id:77,login:"owner"});
    if(url.endsWith("/user/repos?per_page=100&sort=updated"))return response([{full_name:"owner/repo",name:"repo",owner:{login:"owner"},private:true,default_branch:"main"}]);
    if(url.endsWith("/repos/owner/repo"))return response({full_name:"owner/repo",permissions:{admin:true},private:true,default_branch:"main"});
    if(url.endsWith("/repos/owner/repo/pulls")){providerWrites++;return response({number:9,html_url:"https://github.com/owner/repo/pull/9",state:"open",draft:true});}
    return response({},404);
  };
  try{
    await pool.query("CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
    await pool.query("CREATE TABLE IF NOT EXISTS connected_accounts(id SERIAL PRIMARY KEY,user_id INTEGER NOT NULL,platform TEXT NOT NULL,provider_type TEXT DEFAULT 'oauth',external_account_id TEXT,display_name TEXT,scopes JSONB DEFAULT '[]'::jsonb,status TEXT DEFAULT 'active',encrypted_credentials TEXT,metadata JSONB DEFAULT '{}'::jsonb,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,UNIQUE(user_id,platform,external_account_id))");
    await pool.query("CREATE TABLE IF NOT EXISTS audit_events(id SERIAL PRIMARY KEY,user_id INTEGER,action TEXT NOT NULL,platform TEXT,resource TEXT,status TEXT NOT NULL,risk TEXT,metadata JSONB DEFAULT '{}'::jsonb,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
    const user=await pool.query("INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3) RETURNING id",["Control test",email,"not-a-login-hash"]);
    userId=user.rows[0].id;
    await ensureSovereignControlSchema(pool);
    const service=createSovereignControlService({pool,fetchImpl});
    const connected=await service.connectAccount({userId,platform:"github",token:"ghp-integration-test-token",scopes:["repo:read","pull_request:write"]});
    assert.equal(connected.display_name,"owner");
    assert.equal(Object.hasOwn(connected,"encrypted_credentials"),false);
    const listed=await service.listConnections(userId);
    assert.equal(listed.length,1);
    assert.equal(Object.hasOwn(listed[0],"encrypted_credentials"),false);
    const resources=await service.listResources({userId,platform:"github"});
    assert.equal(resources[0].fullName,"owner/repo");
    const read=await service.executeAction({userId,platform:"github",operation:"get_repository",scope:"repo:read",input:{owner:"owner",repo:"repo"}});
    assert.equal(read.result.fullName,"owner/repo");
    await assert.rejects(()=>service.executeAction({userId,platform:"github",operation:"create_pull_request",scope:"pull_request:write",input:{owner:"owner",repo:"repo",title:"Safe",headBranch:"feature"},idempotencyKey:"control-key-0001"}),e=>e.code==="ACCOUNT_APPROVAL_REQUIRED");
    await assert.rejects(()=>service.executeAction({userId,platform:"github",operation:"create_pull_request",scope:"pull_request:write",input:{owner:"owner",repo:"repo",title:"Safe",headBranch:"feature"},approved:true}),e=>e.code==="CONTROL_IDEMPOTENCY_KEY_REQUIRED");
    const action=await service.executeAction({userId,platform:"github",operation:"create_pull_request",scope:"pull_request:write",input:{owner:"owner",repo:"repo",title:"Safe",headBranch:"feature"},approved:true,idempotencyKey:"control-key-0001"});
    assert.equal(action.result.number,9);
    assert.equal(providerWrites,1);
    const replay=await service.executeAction({userId,platform:"github",operation:"create_pull_request",scope:"pull_request:write",input:{owner:"owner",repo:"repo",title:"Safe",headBranch:"feature"},approved:true,idempotencyKey:"control-key-0001"});
    assert.equal(replay.duplicate,true);
    assert.equal(providerWrites,1);
    await assert.rejects(()=>service.executeAction({userId,platform:"github",operation:"create_pull_request",scope:"pull_request:write",input:{owner:"owner",repo:"repo",title:"Different",headBranch:"feature"},approved:true,idempotencyKey:"control-key-0001"}),e=>e.code==="CONTROL_IDEMPOTENCY_CONFLICT");
    const revoked=await service.revokeConnection(userId,"github");
    assert.equal(revoked.status,"revoked");
    await assert.rejects(()=>service.listResources({userId,platform:"github"}),e=>e.code==="ACCOUNT_CONNECTION_REQUIRED");
  }finally{
    if(userId){await pool.query("DELETE FROM connected_accounts WHERE user_id=$1",[userId]);await pool.query("DELETE FROM audit_events WHERE user_id=$1",[userId]);await pool.query("DELETE FROM users WHERE id=$1",[userId]);}
    await pool.end();
    if(oldKey===undefined)delete process.env.IRHCF_CREDENTIALS_KEY;else process.env.IRHCF_CREDENTIALS_KEY=oldKey;
  }
});
function response(payload,status=200){
  return {ok:status>=200&&status<300,status,headers:{get:()=>null},json:async()=>payload};
}
