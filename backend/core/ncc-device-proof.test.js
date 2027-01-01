"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createNccDeviceProofMiddleware, ensureNccDeviceProofSchema, canonicalRequest, verifyDeviceRequestSignature, requestBodyHash } = require("./ncc-device-proof");
function signed(pair, options = {}) {
  const timestamp = String(options.timestamp ?? Date.now()), nonce = options.nonce ?? crypto.randomBytes(24).toString("base64url");
  const method = options.method ?? "POST", path = options.path ?? "/api/payments/nkwasibwe-pay/ncc/card";
  const bodyHash = options.bodyHash ?? crypto.createHash("sha256").update(options.body ?? "", "utf8").digest("hex");
  const signature = crypto.sign("sha256", Buffer.from(canonicalRequest({method,path,timestamp,nonce,bodyHash})),
    {key:pair.privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
  return {timestamp,nonce,method,path,bodyHash,signature};
}
function response() {
  const state={statusCode:200,body:null,headers:{}};
  return {state,status(code){state.statusCode=code;return this;},json(value){state.body=value;return this;},setHeader(k,v){state.headers[k]=v;}};
}
test("valid fresh P-256 proof binds method, path, timestamp, nonce and body hash",()=>{
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"}),publicKeyJwk=pair.publicKey.export({format:"jwk"});
  const proof=signed(pair,{body:'{"amount":10}'});
  assert.equal(verifyDeviceRequestSignature({publicKeyJwk,...proof}),true);
  assert.equal(verifyDeviceRequestSignature({publicKeyJwk,...proof,path:proof.path+"?x=1"}),false);
  assert.equal(verifyDeviceRequestSignature({publicKeyJwk,...proof,bodyHash:crypto.createHash("sha256").update('{"amount":11}').digest("hex")}),false);
  assert.equal(verifyDeviceRequestSignature({publicKeyJwk,...proof,timestamp:String(Date.now()-600000)}),false);
});
test("body hash requires exact captured raw bytes and never reconstructs JSON",()=>{
  const rawBody=Buffer.from('{ "x": 1 }');
  assert.equal(requestBodyHash({rawBody,body:{x:1}}),crypto.createHash("sha256").update(rawBody).digest("hex"));
  assert.throws(()=>requestBodyHash({body:{x:1}}),/Exact raw request bytes/);
  assert.throws(()=>requestBodyHash({rawBody:"not bytes"}),/Exact raw request bytes/);
});
test("middleware rejects requests when exact raw bytes were not captured",async()=>{
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"}),jwk=pair.publicKey.export({format:"jwk"});
  const mw=createNccDeviceProofMiddleware({pool:{async query(){return{rows:[{device_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",status:"active",public_key_jwk:jwk}]};}}});
  const res=response();
  await mw({user:{id:1},method:"POST",originalUrl:"/api/ncc/card",body:{x:1},get:name=>name==="X-NCC-Device-ID"?"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa":""},res,()=>assert.fail("must fail closed"));
  assert.equal(res.state.statusCode,400);
  assert.equal(res.state.body.code,"NCC_RAW_BODY_REQUIRED");
});
test("requires authenticated user",async()=>{
  const mw=createNccDeviceProofMiddleware({pool:{async query(){throw Error("must not query");}}}),res=response();
  await mw({user:null,get:()=>""},res,()=>assert.fail("next must not run"));
  assert.equal(res.state.statusCode,401);assert.equal(res.state.body.code,"NCC_AUTH_REQUIRED");
});
test("requires matching active binding and rejects invalid proof",async()=>{
  const mw=createNccDeviceProofMiddleware({pool:{async query(){return{rows:[{device_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",status:"active",public_key_jwk:{}}]};}}}),res=response();
  await mw({user:{id:1},get:()=>""},res,()=>assert.fail("next must not run"));
  assert.equal(res.state.statusCode,401);assert.equal(res.state.body.code,"NCC_DEVICE_PROOF_INVALID");
});
test("consumes nonce once after valid proof",async()=>{
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"}),jwk=pair.publicKey.export({format:"jwk"});
  const proof=signed(pair,{body:'{"x":1}'});let used=false;
  const pool={async query(sql,params){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[{device_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",status:"active",public_key_jwk:jwk}]};
    if(sql.includes("INSERT INTO ncc_device_request_nonces")){assert.equal(params.length,3);if(used)return{rows:[]};used=true;return{rows:[{nonce_hash:"ok"}]};}
    throw Error("unexpected query");
  }};
  const mw=createNccDeviceProofMiddleware({pool}),headers={"X-NCC-Device-ID":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","X-NCC-Timestamp":proof.timestamp,"X-NCC-Nonce":proof.nonce,"X-NCC-Signature":proof.signature};
  const req={user:{id:7},method:proof.method,originalUrl:proof.path,body:{x:1},rawBody:Buffer.from('{"x":1}'),get:n=>headers[n]||""};
  const first=response();let next=0;await mw(req,first,()=>next++);assert.equal(next,1);
  const second=response();await mw(req,second,()=>next++);assert.equal(second.state.statusCode,409);assert.equal(second.state.body.code,"NCC_DEVICE_REQUEST_REPLAYED");assert.equal(next,1);
});
test("database failure fails closed",async()=>{
  const mw=createNccDeviceProofMiddleware({pool:{async query(){throw Error("offline");}}}),res=response();
  await mw({user:{id:1},get:()=>""},res,()=>assert.fail("must fail closed"));
  assert.equal(res.state.statusCode,503);assert.equal(res.state.body.code,"NCC_DEVICE_PROOF_UNAVAILABLE");
});
test("revoked binding cannot use bootstrap",async()=>{
  const mw=createNccDeviceProofMiddleware({allowUnboundForBootstrap:true,pool:{async query(){return{rows:[{device_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",status:"revoked",public_key_jwk:{}}]};}}}),res=response();
  await mw({user:{id:1},get:()=>""},res,()=>assert.fail("must not pass"));
  assert.equal(res.state.statusCode,401);assert.equal(res.state.body.code,"NCC_DEVICE_PROOF_INVALID");
});
test("bootstrap is allowed only for an account with no binding and no device id",async()=>{
  const mw=createNccDeviceProofMiddleware({allowUnboundForBootstrap:true,pool:{async query(){return{rows:[]};}}}),res=response();let called=false;
  await mw({user:{id:1},get:()=>""},res,()=>called=true);
  assert.equal(called,true);assert.equal(res.state.headers["Cache-Control"],"no-store");
});

test("expired nonce cleanup deletes at most the requested batch with SKIP LOCKED",async()=>{
  const { cleanupExpiredNccDeviceNonces } = require("./ncc-device-proof");
  let captured;
  const pool={async query(sql,params){captured={sql,params};return{rowCount:3,rows:[{nonce_hash:"a"},{nonce_hash:"b"},{nonce_hash:"c"}]};}};
  assert.equal(await cleanupExpiredNccDeviceNonces(pool,{limit:25}),3);
  assert.match(captured.sql,/expires_at <= CURRENT_TIMESTAMP/);
  assert.match(captured.sql,/LIMIT \$1/);
  assert.match(captured.sql,/FOR UPDATE SKIP LOCKED/);
  assert.deepEqual(captured.params,[25]);
});
test("expired nonce cleanup rejects unsafe batch sizes before database access",async()=>{
  const { cleanupExpiredNccDeviceNonces } = require("./ncc-device-proof");
  let queried=false;
  const pool={async query(){queried=true;return{rowCount:0,rows:[]};}};
  for(const limit of [0,-1,1.5,5001,"500"]) await assert.rejects(cleanupExpiredNccDeviceNonces(pool,{limit}),/between 1 and 5000/);
  await assert.rejects(cleanupExpiredNccDeviceNonces(null),/PostgreSQL query interface/);
  assert.equal(queried,false);
});


test("device proof schema creates binding and one-time challenge roots before dependent nonce storage", async () => {
  let captured = "";
  const pool = { async query(sql) { captured = sql; return { rows: [] }; } };
  await ensureNccDeviceProofSchema(pool);
  const binding = captured.indexOf("CREATE TABLE IF NOT EXISTS ncc_device_bindings");
  const challenge = captured.indexOf("CREATE TABLE IF NOT EXISTS ncc_device_challenges");
  const nonce = captured.indexOf("CREATE TABLE IF NOT EXISTS ncc_device_request_nonces");
  assert.ok(binding >= 0 && challenge > binding && nonce > challenge);
  assert.match(captured, /user_id INTEGER NOT NULL UNIQUE REFERENCES users\(id\) ON DELETE CASCADE/);
  assert.match(captured, /purpose TEXT NOT NULL CHECK \(purpose IN \('enroll'\)\)/);
  assert.match(captured, /consumed_at TIMESTAMPTZ/);
  assert.match(captured, /device_id UUID NOT NULL REFERENCES ncc_device_bindings\(device_id\) ON DELETE CASCADE/);
});

test("expired and consumed enrollment challenges are deleted in bounded batches",async()=>{
  const { cleanupExpiredNccDeviceChallenges }=require("./ncc-device-proof");
  let captured;
  const pool={async query(sql,params){captured={sql,params};return{rowCount:2,rows:[{id:"a"},{id:"b"}]};}};
  assert.equal(await cleanupExpiredNccDeviceChallenges(pool,{limit:20}),2);
  assert.match(captured.sql,/expires_at <= CURRENT_TIMESTAMP OR consumed_at IS NOT NULL/);
  assert.match(captured.sql,/LIMIT \$1/);
  assert.match(captured.sql,/FOR UPDATE SKIP LOCKED/);
  assert.deepEqual(captured.params,[20]);
});
test("challenge cleanup rejects unsafe batch sizes before database access",async()=>{
  const { cleanupExpiredNccDeviceChallenges }=require("./ncc-device-proof");
  let queried=false;
  const pool={async query(){queried=true;return{rowCount:0,rows:[]};}};
  for(const limit of [0,-1,1.5,5001,"500"]) await assert.rejects(cleanupExpiredNccDeviceChallenges(pool,{limit}),/between 1 and 5000/);
  await assert.rejects(cleanupExpiredNccDeviceChallenges(null),/PostgreSQL query interface/);
  assert.equal(queried,false);
});


test("expired and consumed enrollment challenges are deleted in bounded SKIP LOCKED batches",async()=>{
  const { cleanupExpiredNccDeviceChallenges } = require("./ncc-device-proof");
  let captured;
  const pool={async query(sql,params){
    captured={sql,params};
    return{rowCount:2,rows:[{id:"challenge-a"},{id:"challenge-b"}]};
  }};
  assert.equal(await cleanupExpiredNccDeviceChallenges(pool,{limit:40}),2);
  assert.match(captured.sql,/expires_at <= CURRENT_TIMESTAMP OR consumed_at IS NOT NULL/);
  assert.ok(captured.sql.includes("LIMIT $1"));
  assert.match(captured.sql,/FOR UPDATE SKIP LOCKED/);
  assert.deepEqual(captured.params,[40]);
});

test("enrollment challenge cleanup rejects unsafe batch sizes before database access",async()=>{
  const { cleanupExpiredNccDeviceChallenges } = require("./ncc-device-proof");
  let queried=false;
  const pool={async query(){queried=true;return{rowCount:0,rows:[]};}};
  for(const limit of [0,-1,1.5,5001,"500"]) {
    await assert.rejects(cleanupExpiredNccDeviceChallenges(pool,{limit}),/between 1 and 5000/);
  }
  await assert.rejects(cleanupExpiredNccDeviceChallenges(null),/PostgreSQL query interface/);
  assert.equal(queried,false);
});

test("server supervises bounded NCC proof cleanup after NCC schemas are ready",()=>{
  const source=fs.readFileSync(path.join(__dirname,"..","server.js"),"utf8");
  const worker=source.indexOf("new NccDeviceNonceCleanupWorker({");
  const supervisor=source.indexOf("new WorkerSupervisor({");
  const registration=source.indexOf('name: "ncc-device-nonce-cleanup"');
  const schema=source.indexOf("await ensureNccCardSchema(pool)");
  const start=source.indexOf("workerSupervisor.start({ startImmediately: true })");
  assert.ok(worker>=0&&supervisor>worker&&registration>supervisor&&schema>registration&&start>schema,
    "the cleanup worker must be registered before startup, and startup must follow NCC schema setup");
  assert.match(source,/nccDeviceNonceCleanupWorker/);
  assert.equal(source.includes("setInterval(cleanupNccDeviceProofData"),false);
});
