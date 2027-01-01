"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {Pool}=require("pg");
const express=require("express");
const {ensureNccDeviceSchema,createNccDeviceRouter,canonicalRequest,importP256PublicKey,createNccDeviceSigningMiddleware}=require("./ncc-device-security");
const DEVICE_ID="123e4567-e89b-42d3-a456-426614174000",USER_ID=17;
function keys(){const p=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});return {privateKey:p.privateKey,publicJwk:p.publicKey.export({format:"jwk"})};}
function response(){return {statusCode:200,body:null,status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;}};}
function poolFor(publicJwk,{missing=false,revoked=false,revokeAfterLookup=false}={}){const used=new Set();return {async query(sql,p){if(sql.includes("DELETE FROM ncc_device_nonces"))return {rowCount:0,rows:[]};if(sql.includes("SELECT public_jwk,status FROM ncc_devices"))return missing||Number(p[1])!==USER_ID?{rows:[]}:{rows:[{public_jwk:publicJwk,status:revoked?"revoked":"active"}]};if(sql.includes("WITH locked_device AS")){const k=p[0]+":"+p[2];if(revokeAfterLookup||used.has(k))return {rowCount:0,rows:[]};used.add(k);return {rowCount:1,rows:[{id:p[0]}]};}throw new Error("Unexpected SQL");}};}
function signedReq(privateKey,{body='{"ok":true}',nonce=crypto.randomBytes(24).toString("base64url"),userId=USER_ID}={}){const method="POST",originalUrl="/api/social/posts?limit=2",timestamp=String(Date.now()),rawBody=Buffer.from(body),hash=crypto.createHash("sha256").update(rawBody).digest("hex"),canonical=canonicalRequest(method,originalUrl,timestamp,nonce,hash),signature=crypto.sign("sha256",Buffer.from(canonical),{key:privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url"),headers={"X-NCC-Device-ID":DEVICE_ID,"X-NCC-Timestamp":timestamp,"X-NCC-Nonce":nonce,"X-NCC-Signature":signature};return {user:{id:userId},method,originalUrl,rawBody,get(k){return headers[k];}};}
test("canonical request binds method, query and body hash",()=>{const a=canonicalRequest("POST","/x?a=1","1","n","h");assert.equal(a.split("\n").length,5);assert.notEqual(a,canonicalRequest("GET","/x?a=1","1","n","h"));assert.notEqual(a,canonicalRequest("POST","/x?a=2","1","n","h"));});
test("only public P-256 JWKs are accepted",()=>{const k=keys();assert.doesNotThrow(()=>importP256PublicKey(k.publicJwk));assert.throws(()=>importP256PublicKey({...k.publicJwk,d:"private"}));assert.throws(()=>importP256PublicKey({kty:"RSA"}));});
test("valid enrolled-device signature is accepted",async()=>{const k=keys(),pool=poolFor(k.publicJwk),mw=createNccDeviceSigningMiddleware({pool}),req=signedReq(k.privateKey),res=response();let next=false;await mw(req,res,()=>{next=true;});assert.equal(next,true);});
test("replayed nonce is rejected",async()=>{const k=keys(),pool=poolFor(k.publicJwk),mw=createNccDeviceSigningMiddleware({pool}),req=signedReq(k.privateKey),a=response(),b=response();let first=false,second=false;await mw(req,a,()=>{first=true;});await mw(req,b,()=>{second=true;});assert.equal(first,true);assert.equal(second,false);assert.equal(b.statusCode,409);});
test("changed body and another user's device are rejected",async()=>{const k=keys(),mw=createNccDeviceSigningMiddleware({pool:poolFor(k.publicJwk)}),req=signedReq(k.privateKey),res=response();req.rawBody=Buffer.from('{"ok":false}');let next=false;await mw(req,res,()=>{next=true;});assert.equal(next,false);assert.equal(res.body.code,"NCC_SIGNATURE_INVALID");const other=response();await mw(signedReq(k.privateKey,{userId:USER_ID+1}),other,()=>{});assert.equal(other.body.code,"NCC_DEVICE_ENROLLMENT_REQUIRED");});
test("revoked or unknown devices are rejected",async()=>{const k=keys(),mw=createNccDeviceSigningMiddleware({pool:poolFor(k.publicJwk,{missing:true})}),res=response();await mw(signedReq(k.privateKey),res,()=>{});assert.equal(res.body.code,"NCC_DEVICE_ENROLLMENT_REQUIRED");});

test("a revoked device cannot silently re-enroll",async()=>{const k=keys(),mw=createNccDeviceSigningMiddleware({pool:poolFor(k.publicJwk,{revoked:true})}),res=response();await mw(signedReq(k.privateKey),res,()=>{});assert.equal(res.statusCode,403);assert.equal(res.body.code,"NCC_DEVICE_REVOKED");});
test("device revoked after signature lookup is rejected atomically",async()=>{const k=keys(),mw=createNccDeviceSigningMiddleware({pool:poolFor(k.publicJwk,{revokeAfterLookup:true})}),res=response();await mw(signedReq(k.privateKey),res,()=>{});assert.equal(res.statusCode,409);assert.equal(res.body.code,"NCC_NONCE_REPLAYED_OR_DEVICE_REVOKED");});

const testDatabaseUrl=process.env.N_INTERNET_TEST_DATABASE_URL||"";
test("PostgreSQL NCC schema and nonce replay guard work end-to-end",{skip:!testDatabaseUrl},async()=>{
  const admin=new Pool({connectionString:testDatabaseUrl});
  const schema="ncc_test_"+crypto.randomBytes(8).toString("hex");
  let pool;
  try{
    await admin.query("CREATE SCHEMA "+schema);
    pool=new Pool({connectionString:testDatabaseUrl,options:"-c search_path="+schema});
    await pool.query("CREATE TABLE users(id SERIAL PRIMARY KEY)");
    const userResult=await pool.query("INSERT INTO users DEFAULT VALUES RETURNING id");
    const userId=Number(userResult.rows[0].id);
    await ensureNccDeviceSchema(pool);
    const k=keys(),deviceId=crypto.randomUUID();
    await pool.query("INSERT INTO ncc_devices(id,user_id,public_jwk,status) VALUES($1,$2,$3::jsonb,'active')",[deviceId,userId,JSON.stringify(k.publicJwk)]);
    const mw=createNccDeviceSigningMiddleware({pool});
    function signedDatabaseRequest(){
      const base=signedReq(k.privateKey,{userId});
      const bodyHash=crypto.createHash("sha256").update(base.rawBody).digest("hex");
      const canonical=canonicalRequest(base.method,base.originalUrl,base.get("X-NCC-Timestamp"),base.get("X-NCC-Nonce"),bodyHash);
      const signature=crypto.sign("sha256",Buffer.from(canonical),{key:k.privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
      const headers={"X-NCC-Device-ID":deviceId,"X-NCC-Timestamp":base.get("X-NCC-Timestamp"),"X-NCC-Nonce":base.get("X-NCC-Nonce"),"X-NCC-Signature":signature};
      return {...base,get(name){return headers[name];}};
    }
    const req=signedDatabaseRequest(),accepted=response();
    let next=false;await mw(req,accepted,()=>{next=true;});
    assert.equal(next,true);
    const replay=response();let replayNext=false;await mw(req,replay,()=>{replayNext=true;});
    assert.equal(replayNext,false);assert.equal(replay.statusCode,409);
    await pool.query("UPDATE ncc_devices SET status='revoked',revoked_at=NOW() WHERE id=$1",[deviceId]);
    const revoked=response();await mw(signedDatabaseRequest(),revoked,()=>{});
    assert.equal(revoked.statusCode,403);assert.equal(revoked.body.code,"NCC_DEVICE_REVOKED");

    const enrollmentKeys=keys();
    const app=express();
    app.use(express.json());
    app.use("/api/ncc/devices",createNccDeviceRouter({pool,authenticateToken:(req,res,next)=>{req.user={id:userId};next();}}));
    const httpServer=await new Promise(resolve=>{const server=app.listen(0,"127.0.0.1",()=>resolve(server));});
    try{
      const base="http://127.0.0.1:"+httpServer.address().port+"/api/ncc/devices";
      const challengeResponse=await fetch(base+"/challenge",{method:"POST"});
      assert.equal(challengeResponse.status,201);
      const challenge=await challengeResponse.json();
      assert.ok(challenge.challengeId&&challenge.challenge);
      const proof=crypto.sign("sha256",Buffer.from(challenge.challenge,"utf8"),{key:enrollmentKeys.privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
      const enrollResponse=await fetch(base+"/enroll",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({challengeId:challenge.challengeId,publicKey:enrollmentKeys.publicJwk,signature:proof})});
      assert.equal(enrollResponse.status,201);
      const enrolled=await enrollResponse.json();
      assert.equal(enrolled.enrolled,true);
      assert.ok(crypto.randomUUID()!==enrolled.deviceId);
      const replayEnrollment=await fetch(base+"/enroll",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({challengeId:challenge.challengeId,publicKey:enrollmentKeys.publicJwk,signature:proof})});
      assert.equal(replayEnrollment.status,401);
      const listedResponse=await fetch(base+"/");
      assert.equal(listedResponse.status,200);
      const listed=await listedResponse.json();
      assert.ok(listed.devices.some(device=>device.id===enrolled.deviceId&&device.status==="active"));
      const revokeResponse=await fetch(base+"/"+enrolled.deviceId,{method:"DELETE"});
      assert.equal(revokeResponse.status,200);
      const afterRevoke=await fetch(base+"/");
      assert.equal((await afterRevoke.json()).devices.find(device=>device.id===enrolled.deviceId).status,"revoked");
    }finally{
      await new Promise((resolve,reject)=>httpServer.close(error=>error?reject(error):resolve()));
    }
  }finally{
    if(pool)await pool.end();
    try{await admin.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE");}finally{await admin.end();}
  }
});
