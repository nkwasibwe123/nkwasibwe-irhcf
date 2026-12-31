"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http");
const fs=require("node:fs");
const path=require("node:path");
const express=require("express");
const {createNccCardRouter,ensureNccCardSchema}=require("./ncc-card-routes");

async function serve(router,fn){
  const app=express();app.use(express.json());app.use(router);
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{await fn("http://127.0.0.1:"+server.address().port);}finally{await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
}
const auth=(req,res,next)=>{req.user={id:42};next();};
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
  assert.match(ddl,/Keep legacy columns untouched/);
  assert.match(ddl,/ncc_backfill/);
  assert.equal(statements.length,2,"device proof nonce schema is initialized after card schema");
});

test("authenticated new account can retrieve its automatically issued free NCC card without extra consent fields",async()=>{
  let issuedFor=null;
  const pool={async query(sql,values){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};
    if(sql.includes("SELECT ncc_issue_member_card")){issuedFor=values[0];return{rows:[]};}
    if(sql.includes("FROM ncc_member_cards"))return{rows:[issuedRow]};
    throw new Error("unexpected database query: "+sql.slice(0,80));
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    const body=await r.json();
    assert.equal(r.status,200);assert.equal(issuedFor,42);
    assert.equal(body.success,true);assert.equal(body.alreadyIssued,true);
    assert.match(body.card.memberNumber,/^250\d{7}$/);
    assert.equal(body.card.cardholderName,"Test Member");
    assert.equal(body.card.cardType,"NCC_FREE_MEMBER");
    assert.equal(body.card.paymentCard,false);
    assert.equal(body.card.realPaymentsEnabled,false);
  });
});

test("NCC card lookup is scoped to the authenticated account",async()=>{
  let params;
  const pool={async query(sql,p){if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};params=p;return{rows:[]};}};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card");assert.equal(r.status,404);assert.deepEqual(params,[42]);
  });
});

test("existing member card is returned unchanged by idempotent automatic issuance",async()=>{
  let ensureCalls=0;
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};
    if(sql.includes("SELECT ncc_issue_member_card")){ensureCalls++;return{rows:[]};}
    if(sql.includes("FROM ncc_member_cards"))return{rows:[{...issuedRow,member_number:"2508812345",cardholder_name:"Existing Member"}]};
    throw new Error("unexpected database query");
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    const body=await r.json();assert.equal(r.status,200);assert.equal(ensureCalls,1);
    assert.equal(body.alreadyIssued,true);assert.equal(body.card.memberNumber,"2508812345");
  });
});

test("NCC issuance fails closed when database card issuance is unavailable",async()=>{
  const pool={async query(sql){if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};throw new Error("database unavailable");}};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(r.status,503);assert.equal((await r.json()).code,"NCC_CARD_ISSUE_UNAVAILABLE");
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

test("device enrollment verifies the signature before atomically consuming its challenge",()=>{
  const source=fs.readFileSync(path.join(__dirname,"ncc-card-routes.js"),"utf8");
  const select=source.indexOf("SELECT id FROM ncc_device_challenges");
  const verify=source.indexOf('crypto.verify("sha256",Buffer.from(challenge');
  const consume=source.indexOf("UPDATE ncc_device_challenges SET consumed_at=CURRENT_TIMESTAMP");
  assert.ok(select>=0&&verify>select&&consume>verify,"challenge lookup, signature verification, then atomic consume must remain ordered");
  assert.match(source,/consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP\\s+RETURNING id/);
});
