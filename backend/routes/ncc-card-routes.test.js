"use strict";
const test=require("node:test");
const crypto=require("node:crypto");
const assert=require("node:assert/strict");
const http=require("node:http");
const fs=require("node:fs");
const path=require("node:path");
const express=require("express");
const {createNccCardRouter,ensureNccCardSchema}=require("./ncc-card-routes");

async function serve(router,fn){
  const app=express();app.use((req,res,next)=>{req.rawBody=Buffer.alloc(0);next();});app.use(express.json({verify(req,res,buf){req.rawBody=Buffer.from(buf);}}));app.use(router);
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{await fn("http://127.0.0.1:"+server.address().port);}finally{await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
}
const auth=(req,res,next)=>{req.user={id:42};next();};

function signedDeviceHeaders({privateKey,deviceId,path,method="GET",body=""}){
  const timestamp=String(Date.now());
  const nonce=crypto.randomBytes(24).toString("base64url");
  const bodyHash=crypto.createHash("sha256").update(Buffer.from(body,"utf8")).digest("hex");
  const canonical=[method,path,timestamp,nonce,bodyHash].join("\n");
  const signature=crypto.sign("sha256",Buffer.from(canonical,"utf8"),
    {key:privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
  return {"X-NCC-Device-ID":deviceId,"X-NCC-Timestamp":timestamp,
    "X-NCC-Nonce":nonce,"X-NCC-Signature":signature};
}
const issuedRow={member_number:"2501234567",status:"active",issued_at:"2026-12-30T00:00:00Z",valid_until:"2031-12-30T00:00:00Z",cardholder_name:"Test Member"};

test("new-account card schema installs transactional automatic issuance and backfills legacy accounts",async()=>{
  const statements=[];
  const pool={async query(sql){statements.push(sql);return{rows:[]};}};
  await ensureNccCardSchema(pool);
  const ddl=statements[0];
  assert.match(ddl,/CREATE OR REPLACE FUNCTION ncc_issue_member_card/);
  assert.match(ddl,/CREATE TRIGGER users_auto_issue_ncc_card\s+AFTER INSERT ON users/);
  assert.match(ddl,/CREATE OR REPLACE FUNCTION ncc_validate_member_number_format/);
  assert.match(ddl,/BEFORE INSERT OR UPDATE ON ncc_member_cards/);
  assert.match(ddl,/ALTER COLUMN sex_code DROP NOT NULL/);
  assert.match(ddl,/ALTER COLUMN sex_code_public_consent DROP NOT NULL/);
  assert.match(ddl,/ALTER COLUMN sex_code_public_consent DROP DEFAULT/);
  assert.match(ddl,/pg_get_constraintdef\(oid\) ILIKE/);
  assert.doesNotMatch(ddl,/DROP COLUMN\s+(?:IF EXISTS\s+)?(?:sex_code|sex_code_public_consent)/i,"historical values must be preserved");
  assert.match(ddl,/ncc_backfill/);
  assert.equal(statements.length,2,"device proof nonce schema is initialized after card schema");
});

test("unbound authenticated account cannot issue or retrieve an NCC card with bearer token alone",async()=>{
  let cardQuery=false,issueQuery=false;
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};
    if(sql.includes("FROM ncc_member_cards"))cardQuery=true;
    if(sql.includes("SELECT ncc_issue_member_card"))issueQuery=true;
    throw new Error("unexpected database query");
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const read=await fetch(base+"/ncc/card");
    assert.equal(read.status,401);
    assert.equal((await read.json()).code,"NCC_DEVICE_PROOF_INVALID");
    const issue=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(issue.status,401);
    assert.equal((await issue.json()).code,"NCC_DEVICE_PROOF_INVALID");
  });
  assert.equal(cardQuery,false,"unbound user must not read card data");
  assert.equal(issueQuery,false,"unbound user must not trigger card issuance");
});

test("unbound card lookup is rejected before querying any account card",async()=>{
  let cardRead=false;
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};
    if(sql.includes("FROM ncc_member_cards"))cardRead=true;
    return{rows:[]};
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card");
    assert.equal(r.status,401);
    assert.equal((await r.json()).code,"NCC_DEVICE_PROOF_INVALID");
  });
  assert.equal(cardRead,false);
});

test("unbound account cannot invoke idempotent issuance even when a card may already exist",async()=>{
  let issueCalled=false;
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};
    if(sql.includes("SELECT ncc_issue_member_card"))issueCalled=true;
    return{rows:[]};
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(r.status,401);
    assert.equal((await r.json()).code,"NCC_DEVICE_PROOF_INVALID");
  });
  assert.equal(issueCalled,false);
});

test("unbound account receives device-proof denial before database outage handling",async()=>{
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};
    throw new Error("database unavailable");
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(r.status,401);
    assert.equal((await r.json()).code,"NCC_DEVICE_PROOF_INVALID");
  });
});

test("rate-limited issuance returns 429 without creating a card",async()=>{
  let queried=false;
  const pool={async query(){queried=true;throw new Error("must not query");}};
  await serve(createNccCardRouter({pool,authenticateToken:auth,checkRateLimit:()=>({allowed:false,retryAfter:30})}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(r.status,429);assert.equal(r.headers.get("retry-after"),"30");
  });
  assert.equal(queried,false);
});

test("bound NCC card read rejects bearer-only requests without a device signature",async()=>{
  let cardRead=false;
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[{device_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",status:"active",public_key_jwk:{}}]};
    if(sql.includes("FROM ncc_member_cards")){cardRead=true;return{rows:[]};}
    throw new Error("unexpected SQL");
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card");assert.equal(r.status,401);
    assert.equal((await r.json()).code,"NCC_DEVICE_PROOF_INVALID");
  });
  assert.equal(cardRead,false);
});

test("bound NCC card issuance rejects bearer-only requests without a device signature",async()=>{
  let issueCalled=false;
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[{device_id:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",status:"active",public_key_jwk:{}}]};
    if(sql.includes("SELECT ncc_issue_member_card"))issueCalled=true;
    throw new Error("unexpected SQL");
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(r.status,401);
    assert.equal((await r.json()).code,"NCC_DEVICE_PROOF_INVALID");
  });
  assert.equal(issueCalled,false,"card issuance must not run before device proof succeeds");
});

test("server mounts NCC card endpoints under the documented /api/ncc path",()=>{
  const serverSource=fs.readFileSync(path.join(__dirname,"..","server.js"),"utf8");
  assert.match(serverSource,/app\.use\("\/api",\s*createNccCardRouter\(/);
  assert.doesNotMatch(serverSource,/app\.use\("\/api\/payments\/nkwasibwe-pay",\s*createNccCardRouter\(/);
});

test("Google sign-in account creation is covered by the NCC users trigger before the server accepts traffic",()=>{
  const serverSource=fs.readFileSync(path.join(__dirname,"..","server.js"),"utf8");
  const googleSource=fs.readFileSync(path.join(__dirname,"google-signin-auth.js"),"utf8");
  assert.match(googleSource,/INSERT INTO users \(name,email,password_hash\) VALUES/);
  assert.match(serverSource,/createGoogleSignInRouter\(/);
  const schemaReady=serverSource.indexOf("await ensureNccCardSchema(pool)");
  const serverListen=serverSource.indexOf("app.listen(");
  assert.notEqual(schemaReady,-1,"NCC card trigger schema must be initialized at startup");
  assert.notEqual(serverListen,-1,"server listen call must exist");
  assert.ok(schemaReady < serverListen,"NCC issuance trigger must exist before HTTP traffic is accepted");
  assert.match(serverSource,/app\.use\("\/api\/auth",\s*createGoogleSignInRouter\(/);
});

test("device enrollment verifies the signature and atomically consumes its challenge with the binding",()=>{
  const source=fs.readFileSync(path.join(__dirname,"ncc-card-routes.js"),"utf8");
  const verify=source.indexOf('crypto.verify("sha256",Buffer.from(challenge');
  const begin=source.indexOf('await client.query("BEGIN")');
  const select=source.indexOf("SELECT id FROM ncc_device_challenges");
  const consume=source.indexOf("UPDATE ncc_device_challenges SET consumed_at=CURRENT_TIMESTAMP");
  const insert=source.indexOf("INSERT INTO ncc_device_bindings");
  const commit=source.indexOf('await client.query("COMMIT")');
  assert.ok(verify>=0&&begin>verify&&select>begin&&consume>select&&insert>consume&&commit>insert,
    "signature verification, locked challenge, consume, binding insert and commit must remain ordered");
  assert.match(source,/FOR UPDATE/);
  assert.match(source,/await client\.query\("ROLLBACK"\)/);
  assert.match(source,/consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP\s+RETURNING id/);
});

test("bound device with a valid signature can retrieve its own NCC card",async()=>{
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const jwk=pair.publicKey.export({format:"jwk"});
  const deviceId="cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  let cardRead=false;
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[{device_id:deviceId,status:"active",public_key_jwk:jwk}]};
    if(sql.includes("INSERT INTO ncc_device_request_nonces"))return{rows:[{nonce_hash:"accepted"}]};
    if(sql.includes("FROM ncc_member_cards")){cardRead=true;return{rows:[issuedRow]};}
    throw new Error("unexpected SQL: "+sql);
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const path="/ncc/card";
    const response=await fetch(base+path,{headers:signedDeviceHeaders({privateKey:pair.privateKey,deviceId,path})});
    assert.equal(response.status,200);
    const body=await response.json();
    assert.equal(body.card.memberNumber,issuedRow.member_number);
    assert.equal(body.card.paymentCard,false);
  });
  assert.equal(cardRead,true);
});

test("bound device with a valid exact-body signature can idempotently issue its NCC card",async()=>{
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const jwk=pair.publicKey.export({format:"jwk"});
  const deviceId="dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  let issueCalled=false,readCalled=false;
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[{device_id:deviceId,status:"active",public_key_jwk:jwk}]};
    if(sql.includes("INSERT INTO ncc_device_request_nonces"))return{rows:[{nonce_hash:"accepted"}]};
    if(sql.includes("SELECT ncc_issue_member_card")){issueCalled=true;return{rows:[]};}
    if(sql.includes("FROM ncc_member_cards")){readCalled=true;return{rows:[issuedRow]};}
    throw new Error("unexpected SQL: "+sql);
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const path="/ncc/card/issue",body="{}";
    const response=await fetch(base+path,{method:"POST",headers:{"content-type":"application/json",
      ...signedDeviceHeaders({privateKey:pair.privateKey,deviceId,path,method:"POST",body})},body});
    assert.equal(response.status,200);
    const result=await response.json();
    assert.equal(result.card.memberNumber,issuedRow.member_number);
  });
  assert.equal(issueCalled,true);
  assert.equal(readCalled,true);
});


function enrollmentRequest(pair, challengeId="eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee") {
  const challenge="one-time-ncc-enrollment-challenge";
  const signature=crypto.sign("sha256",Buffer.from(challenge,"utf8"),
    {key:pair.privateKey,dsaEncoding:"ieee-p1363"}).toString("base64url");
  return {challengeId,challenge,signature,publicKey:pair.publicKey.export({format:"jwk"})};
}

test("device enrollment commits challenge consumption and binding creation atomically",async()=>{
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const statements=[];
  const client={
    async query(sql){
      statements.push(sql.trim().split(/\s+/).slice(0,4).join(" "));
      if(sql.includes("SELECT id FROM ncc_device_challenges"))return{rows:[{id:"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}]};
      if(sql.includes("UPDATE ncc_device_challenges"))return{rows:[{id:"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}]};
      if(sql.includes("INSERT INTO ncc_device_bindings"))return{rows:[{device_id:"ffffffff-ffff-4fff-8fff-ffffffffffff",enrolled_at:"2026-12-31T00:00:00Z"}]};
      return{rows:[]};
    },
    release(){statements.push("RELEASE");}
  };
  const pool={async query(){return{rows:[]};},async connect(){return client;}};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const response=await fetch(base+"/ncc/device/enroll",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify(enrollmentRequest(pair))});
    assert.equal(response.status,201);
    const result=await response.json();
    assert.equal(result.success,true);
  });
  const begin=statements.indexOf("BEGIN");
  const select=statements.findIndex(s=>s.startsWith("SELECT id FROM ncc_device_challenges"));
  const consume=statements.findIndex(s=>s.startsWith("UPDATE ncc_device_challenges"));
  const insert=statements.findIndex(s=>s.startsWith("INSERT INTO ncc_device_bindings"));
  const commit=statements.indexOf("COMMIT");
  assert.ok(begin>=0&&select>begin&&consume>select&&insert>consume&&commit>insert,
    "challenge consumption and device binding must be inside one transaction");
  assert.ok(statements.includes("RELEASE"));
});

test("device enrollment rolls back challenge consumption when a binding already exists",async()=>{
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const statements=[];
  const client={
    async query(sql){
      statements.push(sql.trim().split(/\s+/).slice(0,4).join(" "));
      if(sql.includes("SELECT id FROM ncc_device_challenges"))return{rows:[{id:"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}]};
      if(sql.includes("UPDATE ncc_device_challenges"))return{rows:[{id:"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"}]};
      if(sql.includes("INSERT INTO ncc_device_bindings"))return{rows:[]};
      return{rows:[]};
    },
    release(){statements.push("RELEASE");}
  };
  const pool={async query(){return{rows:[]};},async connect(){return client;}};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const response=await fetch(base+"/ncc/device/enroll",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify(enrollmentRequest(pair))});
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,"NCC_DEVICE_ALREADY_BOUND");
  });
  assert.ok(statements.includes("ROLLBACK"));
  assert.ok(!statements.includes("COMMIT"));
  assert.ok(statements.includes("RELEASE"));
});


test("revoked NCC device binding must use verified recovery instead of ordinary enrollment",async()=>{
  let challengeInsert=false;
  const pool={async query(sql){
    if(sql.includes("SELECT status FROM ncc_device_bindings"))return{rows:[{status:"revoked"}]};
    if(sql.includes("INSERT INTO ncc_device_challenges"))challengeInsert=true;
    throw new Error("unexpected query");
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const response=await fetch(base+"/ncc/device/challenge",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,"NCC_DEVICE_RECOVERY_REQUIRED");
  });
  assert.equal(challengeInsert,false,"revoked binding must not create a challenge that cannot complete");
});
