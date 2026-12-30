"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const http=require("node:http");
const express=require("express");
const {createNccCardRouter}=require("./ncc-card-routes");

async function serve(router,fn){
  const app=express();app.use(express.json());app.use(router);
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{await fn("http://127.0.0.1:"+server.address().port);}finally{await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
}
const auth=(req,res,next)=>{req.user={id:42};next();};

test("NCC issue requires explicit free-card and public-category consent",async()=>{
  const pool={async query(sql){if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};throw new Error("unexpected database access");}};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    let r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({})});
    assert.equal(r.status,400);assert.equal((await r.json()).code,"CONFIRM_FREE_CARD_REQUIRED");
    r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmFreeCard:true,sexCode:"7"})});
    assert.equal(r.status,400);assert.equal((await r.json()).code,"PUBLIC_SEX_CODE_CONSENT_REQUIRED");
  });
});

test("NCC creates 10-digit Rwanda number using fixed NCC and selected category digits",async()=>{
  let insert;
  const pool={async query(sql,values){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};
    if(sql.includes("INSERT INTO ncc_member_cards")){insert=values;return{rows:[{member_number:values[2],status:"active",issued_at:"2026-12-30T00:00:00Z",valid_until:"2031-12-30T00:00:00Z"}]};}
    if(sql.includes("SELECT name FROM users"))return{rows:[{name:"Test Member"}]};
    throw new Error("unexpected SQL");
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmFreeCard:true,sexCode:"7",publicSexCodeConsent:true})});
    const body=await r.json();assert.equal(r.status,201);assert.match(body.card.memberNumber,/^25087\d{5}$/);
    assert.equal(body.card.memberNumber.length,10);assert.equal(body.card.cardholderName,"Test Member");assert.equal(body.card.validThru,"12/31");assert.equal(body.card.paymentCard,false);assert.equal(insert[1],42);
  });
});

test("NCC card lookup is scoped to authenticated account",async()=>{
  let params;
  const pool={async query(sql,p){if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};params=p;return{rows:[]};}};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card");assert.equal(r.status,404);assert.deepEqual(params,[42]);
  });
});

test("existing member card is returned unchanged with its validity date",async()=>{
  const pool={async query(sql){
    if(sql.includes("SELECT device_id,status,public_key_jwk"))return{rows:[]};
    if(sql.includes("INSERT INTO ncc_member_cards"))return{rows:[]};
    if(sql.includes("FROM ncc_member_cards"))return{rows:[{member_number:"2508812345",status:"active",issued_at:"2026-12-30T00:00:00Z",valid_until:"2031-12-30T00:00:00Z",cardholder_name:"Existing Member"}]};
    throw new Error("unexpected SQL");
  }};
  await serve(createNccCardRouter({pool,authenticateToken:auth}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmFreeCard:true,sexCode:"8",publicSexCodeConsent:true})});
    const body=await r.json();assert.equal(r.status,200);assert.equal(body.alreadyIssued,true);
    assert.equal(body.card.memberNumber,"2508812345");assert.equal(body.card.validThru,"12/31");
  });
});

test("rate-limited issuance returns 429 without creating a card",async()=>{
  let queried=false;
  const pool={async query(){queried=true;throw new Error("must not query");}};
  await serve(createNccCardRouter({pool,authenticateToken:auth,checkRateLimit:()=>({allowed:false,retryAfter:30})}),async base=>{
    const r=await fetch(base+"/ncc/card/issue",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmFreeCard:true,sexCode:"7",publicSexCodeConsent:true})});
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
    const r=await fetch(base+"/ncc/card");
    assert.equal(r.status,401);
    assert.equal((await r.json()).code,"NCC_DEVICE_PROOF_INVALID");
  });
  assert.equal(cardRead,false);
});
