"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { ensureMarketplaceExpansionSchema, createMarketplaceExpansionRouter } = require("./marketplace-expansion");

async function request(app, path, { method="GET", body, user={id:7} }={}) {
  const server = await new Promise(resolve => { const s=app.listen(0,"127.0.0.1",()=>resolve(s)); });
  try {
    const response = await fetch("http://127.0.0.1:"+server.address().port+path, {
      method, headers:{"Content-Type":"application/json"}, body:body?JSON.stringify(body):undefined
    });
    return { status:response.status, body:await response.json() };
  } finally { await new Promise(resolve=>server.close(resolve)); }
}
function appWith(pool,user={id:7}) {
  const app=express();app.use(express.json());
  app.use("/api/marketplace",createMarketplaceExpansionRouter({pool,authenticateToken:(req,res,next)=>{req.user=user;next();}}));
  return app;
}

test("marketplace expansion schema creates buyer RFQs and unique seller quotations", async()=>{
  let sql="";await ensureMarketplaceExpansionSchema({async query(value){sql=value;return{rows:[]};}});
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_rfqs/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_rfq_quotes/);
  assert.match(sql,/UNIQUE \(rfq_id, seller_user_id\)/);
  assert.match(sql,/CHECK \(quantity BETWEEN 1 AND 10000000\)/);
});

test("RFQ creation validates fields and takes buyer identity from authentication", async()=>{
  let params;
  const app=appWith({async query(sql,values){params=values;return{rows:[{id:"3",buyer_user_id:7,title:values[1]}]};}});
  const bad=await request(app,"/api/marketplace/rfqs",{method:"POST",body:{title:"bad",description:"short",category:"x",quantity:0,currency:"BTC",destinationCountry:"Rwanda",buyerUserId:999}});
  assert.equal(bad.status,400);
  const good=await request(app,"/api/marketplace/rfqs",{method:"POST",body:{title:"Bulk maize order",description:"Need clean dry maize for a school supplier contract.",category:"Agriculture",quantity:500,currency:"RWF",destinationCountry:"Rwanda",buyerUserId:999}});
  assert.equal(good.status,201);
  assert.equal(params[0],7);
});

test("only approved sellers can quote and a buyer cannot quote their own RFQ", async()=>{
  const unapproved=appWith({async query(sql){if(sql.includes("FROM commerce_sellers"))return{rows:[{status:"pending"}]};return{rows:[]};}},{id:9});
  const blocked=await request(unapproved,"/api/marketplace/rfqs/2/quotes",{method:"POST",body:{unitPriceMinor:1200,currency:"RWF",minimumQuantity:1,leadTimeDays:2}});
  assert.equal(blocked.status,403);
  const approved=appWith({async query(sql){if(sql.includes("FROM commerce_sellers"))return{rows:[{status:"approved"}]};if(sql.includes("FROM marketplace_rfqs"))return{rows:[{id:"2",buyer_user_id:9,status:"open",currency:"RWF"}]};return{rows:[]};}},{id:9});
  const own=await request(approved,"/api/marketplace/rfqs/2/quotes",{method:"POST",body:{unitPriceMinor:1200,currency:"RWF",minimumQuantity:1,leadTimeDays:2}});
  assert.equal(own.status,403);
});

test("supplier quotes must match RFQ currency, quantity and uniqueness constraints", async()=>{
  let inserted=0;
  const pool={async query(sql){
    if(sql.includes("FROM commerce_sellers"))return{rows:[{status:"approved"}]};
    if(sql.includes("FROM marketplace_rfqs"))return{rows:[{id:"2",buyer_user_id:7,status:"open",currency:"RWF",quantity:50}]};
    if(sql.includes("INSERT INTO marketplace_rfq_quotes")){inserted++;return{rows:inserted===1?[{id:"8",rfq_id:"2"}]:[]};}
    return{rows:[]};
  }};
  const app=appWith(pool,{id:9});
  const mismatch=await request(app,"/api/marketplace/rfqs/2/quotes",{method:"POST",body:{unitPriceMinor:1200,currency:"USD",minimumQuantity:1,leadTimeDays:2}});
  assert.equal(mismatch.status,400);
  const quantityMismatch=await request(app,"/api/marketplace/rfqs/2/quotes",{method:"POST",body:{unitPriceMinor:1200,currency:"RWF",minimumQuantity:51,leadTimeDays:2}});
  assert.equal(quantityMismatch.status,400);
  const first=await request(app,"/api/marketplace/rfqs/2/quotes",{method:"POST",body:{unitPriceMinor:1200,currency:"RWF",minimumQuantity:1,leadTimeDays:2}});
  const duplicate=await request(app,"/api/marketplace/rfqs/2/quotes",{method:"POST",body:{unitPriceMinor:1300,currency:"RWF",minimumQuantity:1,leadTimeDays:3}});
  assert.equal(first.status,201);assert.equal(duplicate.status,409);
});

test("buyers see all quotes on their RFQ while suppliers see only their own quote", async()=>{
  const pool={async query(sql,params){
    if(sql.includes("SELECT buyer_user_id FROM marketplace_rfqs"))return{rows:[{buyer_user_id:7}]};
    if(sql.includes("FROM marketplace_rfq_quotes"))return{rows:[{id:"1",seller_user_id:9}]};
    return{rows:[]};
  }};
  const buyer=await request(appWith(pool,{id:7}),"/api/marketplace/rfqs/2/quotes");
  assert.equal(buyer.status,200);
  const supplier=await request(appWith(pool,{id:9}),"/api/marketplace/rfqs/2/quotes");
  assert.equal(supplier.status,200);
  const outsider=await request(appWith({async query(sql){if(sql.includes("SELECT buyer_user_id"))return{rows:[{buyer_user_id:7}]};return{rows:[]};}},{id:11}),"/api/marketplace/rfqs/2/quotes");
  assert.equal(outsider.status,403);
});

test("RFQ owner can close a request but another account cannot", async()=>{
  const pool={async query(sql,params){if(sql.includes("UPDATE marketplace_rfqs"))return{rows:params[1]===7?[{id:"2",status:"closed"}]:[]};return{rows:[]};}};
  const buyer=await request(appWith(pool,{id:7}),"/api/marketplace/rfqs/2/close",{method:"POST"});
  const other=await request(appWith(pool,{id:8}),"/api/marketplace/rfqs/2/close",{method:"POST"});
  assert.equal(buyer.status,200);assert.equal(other.status,404);
});

test("RFQ creation rejects impossible calendar dates", async()=>{
  const app=appWith({async query(){return{rows:[]};}});
  const response=await request(app,"/api/marketplace/rfqs",{method:"POST",body:{title:"Bulk rice supply",description:"Need packaged rice for a regional wholesale contract.",category:"Food",quantity:100,currency:"RWF",destinationCountry:"Rwanda",neededBy:"2026-99-40"}});
  assert.equal(response.status,400);
});
