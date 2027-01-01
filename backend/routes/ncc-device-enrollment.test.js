"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http");
const crypto=require("node:crypto");
const express=require("express");
const {createNccCardRouter}=require("./ncc-card-routes");

async function serve(router,fn){
  const app=express();app.use(express.json());app.use(router);
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{await fn("http://127.0.0.1:"+server.address().port);}
  finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
}
const auth=(req,res,next)=>{req.user={id:42};next();};

test("NCC device enrollment requires a fresh challenge and valid P-256 proof",async()=>{
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const exported=pair.publicKey.export({format:"jwk"});
  const publicKey={kty:exported.kty,crv:exported.crv,x:exported.x,y:exported.y,ext:true,key_ops:["verify"]};
  let challengeHash="",consumed=false,stored=null;
  const handleQuery=async(sql,values)=>{
    if(sql.includes("SELECT id FROM ncc_device_challenges")){if(values[1]!==42||values[2]!==challengeHash)return{rows:[]};return{rows:[{id:values[0]}]};}
    if(sql.includes("UPDATE ncc_device_challenges SET consumed_at")){
      if(consumed||values[1]!==42||values[2]!==challengeHash)return{rows:[]};
      consumed=true;return{rows:[{id:values[0]}]};
    }
    if(sql.includes("INSERT INTO ncc_device_bindings")){
      if(stored)return{rows:[]};
      stored={userId:values[0],deviceId:values[1],jwk:JSON.parse(values[2])};
      return{rows:[{device_id:values[1],enrolled_at:"2026-12-30T00:00:00Z"}]};
    }
    return{rows:[]};
  };
  const pool={
    async query(sql,values){
      if(sql.includes("SELECT status FROM ncc_device_bindings"))return{rows:[]};
      if(sql.includes("INSERT INTO ncc_device_challenges")){challengeHash=values[2];return{rows:[]};}
      throw new Error("unexpected pool SQL: "+sql);
    },
    async connect(){return{query:handleQuery,release(){}};}
  };
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const challengeResponse=await fetch(base+"/ncc/device/challenge",{method:"POST"});
    const challengeBody=await challengeResponse.json();
    assert.equal(challengeResponse.status,200);
    const signature=crypto.sign("sha256",Buffer.from(challengeBody.challenge,"utf8"),
      {key:pair.privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
    const enrollResponse=await fetch(base+"/ncc/device/enroll",{method:"POST",
      headers:{"content-type":"application/json"},
      body:JSON.stringify({challengeId:challengeBody.challengeId,challenge:challengeBody.challenge,signature,publicKey})});
    const enrolled=await enrollResponse.json();
    assert.equal(enrollResponse.status,201);
    assert.equal(enrolled.device.status,"active");
    assert.equal(enrolled.enforcement,"CARD_API_DEVICE_BOUND");
    assert.match(enrolled.message,/social and communication endpoints also require the enrolled device signature/i);
    assert.equal(stored.userId,42);
    assert.equal(stored.jwk.d,undefined,"private key material must never be stored");
    const replay=await fetch(base+"/ncc/device/enroll",{method:"POST",
      headers:{"content-type":"application/json"},
      body:JSON.stringify({challengeId:challengeBody.challengeId,challenge:challengeBody.challenge,signature,publicKey})});
    assert.equal(replay.status,401);
    assert.equal((await replay.json()).code,"NCC_DEVICE_CHALLENGE_INVALID_OR_EXPIRED");
  });
});

test("NCC device enrollment rejects malformed public keys before database writes",async()=>{
  let writes=0;
  const pool={async query(sql){if(sql.includes("INSERT")||sql.includes("UPDATE"))writes++;return{rows:[]};}};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const response=await fetch(base+"/ncc/device/enroll",{method:"POST",
      headers:{"content-type":"application/json"},
      body:JSON.stringify({challengeId:crypto.randomUUID(),challenge:"test",signature:"bad",publicKey:{kty:"RSA"}})});
    assert.equal(response.status,400);
    assert.equal((await response.json()).code,"NCC_DEVICE_PROOF_INVALID");
  });
  assert.equal(writes,0);
});

test("invalid enrollment signature does not consume the one-time challenge",async()=>{
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const other=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const exported=pair.publicKey.export({format:"jwk"});
  const publicKey={kty:exported.kty,crv:exported.crv,x:exported.x,y:exported.y,ext:true,key_ops:["verify"]};
  let challengeHash="",consumeCalls=0;
  const pool={async query(sql,values){
    if(sql.includes("SELECT status FROM ncc_device_bindings"))return{rows:[]};
    if(sql.includes("INSERT INTO ncc_device_challenges")){challengeHash=values[2];return{rows:[]};}
    if(sql.includes("SELECT id FROM ncc_device_challenges"))return{rows:values[1]===42&&values[2]===challengeHash?[{id:values[0]}]:[]};
    if(sql.includes("UPDATE ncc_device_challenges SET consumed_at")){consumeCalls++;return{rows:[{id:values[0]}]};}
    throw new Error("unexpected SQL: "+sql);
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const issued=await fetch(base+"/ncc/device/challenge",{method:"POST"});
    const challenge=await issued.json();
    const invalid=crypto.sign("sha256",Buffer.from(challenge.challenge,"utf8"),
      {key:other.privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
    const response=await fetch(base+"/ncc/device/enroll",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({challengeId:challenge.challengeId,challenge:challenge.challenge,signature:invalid,publicKey})});
    assert.equal(response.status,401);
    assert.equal((await response.json()).code,"NCC_DEVICE_SIGNATURE_INVALID");
    assert.equal(consumeCalls,0,"invalid signatures must not consume the challenge");
  });
});
