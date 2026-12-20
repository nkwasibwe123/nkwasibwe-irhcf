"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const express=require("express");
const {ensureMarketplaceOffersSchema,createMarketplaceOffersRouter}=require("./marketplace-offers");

async function request(app,path,{method="GET",body,user={id:7}}={}) {
 const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
 try {const response=await fetch("http://127.0.0.1:"+server.address().port+path,{method,headers:{"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});return{status:response.status,body:await response.json()};}
 finally {await new Promise(resolve=>server.close(resolve));}
}
function appWith(pool,user={id:7},now=()=>new Date("2026-12-20T00:00:00.000Z")) {
 const app=express();app.use(express.json());app.use("/api/marketplace",createMarketplaceOffersRouter({pool,authenticateToken:(req,res,next)=>{req.user=user;next();},now}));return app;
}
function fakePool({product,offer}={}) {
 const events=[];
 const state={...offer};
 const client={async query(sql,values=[]){
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return{rows:[]};
  if(sql.includes("SELECT o.*,p.price_minor AS live_list_price"))return{rows:state? [{...state,live_list_price:product?.price_minor,stock_quantity:product?.stock_quantity,active:product?.active}]:[]};
  if(sql.includes("UPDATE marketplace_offers SET status='expired'")){state.status="expired";return{rows:[]};}
  if(sql.includes("UPDATE marketplace_offers SET status='withdrawn'")){state.status="withdrawn";return{rows:[]};}
  if(sql.includes("UPDATE marketplace_offers SET current_price_minor")){state.current_price_minor=values[1];state.last_actor_role=values[2];return{rows:[]};}
  if(sql.includes("UPDATE marketplace_offers SET status=$2")){state.status=values[1];return{rows:[]};}
  if(sql.includes("INSERT INTO marketplace_offer_events")){events.push(values);return{rows:[]};}
  if(sql.includes("SELECT id,status,current_price_minor"))return{rows:[{id:state.id,status:state.status,current_price_minor:state.current_price_minor,quantity:state.quantity,currency:state.currency,last_actor_role:state.last_actor_role,expires_at:state.expires_at}]};
  throw new Error("Unexpected transaction SQL: "+sql);
 },release(){}};
 const pool={
  async query(sql,values=[]){
   if(sql.includes("FROM commerce_products p JOIN commerce_sellers"))return{rows:product?[product]:[]};
   if(sql.includes("SELECT o.id,o.product_id,p.name"))return{rows:[]};
   if(sql.includes("SELECT e.id,e.actor_role"))return{rows:events.map((e,i)=>({id:i+1,actor_role:e[2],action:e[3],price_minor:e[4]}))};
   if(sql.includes("SELECT id FROM marketplace_offers"))return{rows:state&&String(state.id)===String(values[0])?[{id:state.id}]:[]};
   throw new Error("Unexpected pool SQL: "+sql);
  },
  async connect(){return client;}
 };
 return{pool,state,events};
}

test("offer schema stores immutable negotiation events and account references",async()=>{
 let sql="";await ensureMarketplaceOffersSchema({async query(v){sql=v;return{rows:[]};}});
 assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_offers/);
 assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_offer_events/);
 assert.match(sql,/REFERENCES commerce_products/);
});

test("buyer can make a valid offer on another approved seller's in-stock product",async()=>{
 const fake=fakePool({product:{id:3,name:"Rice",price_minor:10000,currency:"RWF",stock_quantity:20,seller_user_id:9,active:true,seller_status:"approved"}});
 const app=appWith({...fake.pool,async connect(){return{...await fake.pool.connect(),query:async(sql,v)=>{if(sql.includes("INSERT INTO marketplace_offers")){fake.state={id:5,product_id:3,buyer_user_id:7,seller_user_id:9,current_price_minor:v[5],quantity:v[6],currency:"RWF",status:"open",last_actor_role:"buyer",expires_at:v[7]};return{rows:[fake.state]};}return fake.pool.connect().then(c=>c.query(sql,v));}};}});
 const r=await request(app,"/api/marketplace/offers",{method:"POST",body:{productId:3,priceMinor:8000,quantity:2}});
 assert.equal(r.status,201);assert.equal(r.body.offer.buyer_user_id,7);
});

test("buyer cannot offer on own product, out-of-stock quantity, or list price",async()=>{
 const product={id:3,name:"Rice",price_minor:10000,currency:"RWF",stock_quantity:2,seller_user_id:7,active:true,seller_status:"approved"};
 const own=await request(appWith(fakePool({product})),"/api/marketplace/offers",{method:"POST",body:{productId:3,priceMinor:8000,quantity:1}});
 assert.equal(own.status,403);
 const unavailable=await request(appWith(fakePool({product:{...product,seller_user_id:9}})),"/api/marketplace/offers",{method:"POST",body:{productId:3,priceMinor:8000,quantity:3}});
 assert.equal(unavailable.status,400);
 const samePrice=await request(appWith(fakePool({product:{...product,seller_user_id:9}})),"/api/marketplace/offers",{method:"POST",body:{productId:3,priceMinor:10000,quantity:1}});
 assert.equal(samePrice.status,400);
});

test("only the other party can counter and buyer can accept a seller counter",async()=>{
 const offer={id:4,buyer_user_id:7,seller_user_id:9,status:"open",last_actor_role:"buyer",current_price_minor:8000,list_price_minor:10000,quantity:1,currency:"RWF",expires_at:"2026-12-27T00:00:00.000Z"};
 const seller=fakePool({product:{price_minor:10000,stock_quantity:5,active:true},offer});
 const sellerResponse=await request(appWith(seller.pool,{id:9}),"/api/marketplace/offers/4/respond",{method:"POST",body:{action:"counter",priceMinor:8500}});
 assert.equal(sellerResponse.status,200);assert.equal(seller.state.current_price_minor,8500);assert.equal(seller.state.last_actor_role,"seller");
 const buyerResponse=await request(appWith(seller.pool,{id:7}),"/api/marketplace/offers/4/respond",{method:"POST",body:{action:"accept"}});
 assert.equal(buyerResponse.status,200);assert.equal(buyerResponse.body.offer.status,"accepted");
 assert.match(buyerResponse.body.notice,/does not create an order/);
});

test("a party cannot act twice in succession and outsiders cannot read or change offers",async()=>{
 const offer={id:4,buyer_user_id:7,seller_user_id:9,status:"open",last_actor_role:"buyer",current_price_minor:8000,list_price_minor:10000,quantity:1,currency:"RWF",expires_at:"2026-12-27T00:00:00.000Z"};
 const fake=fakePool({product:{price_minor:10000,stock_quantity:5,active:true},offer});
 const sameTurn=await request(appWith(fake.pool,{id:7}),"/api/marketplace/offers/4/respond",{method:"POST",body:{action:"counter",priceMinor:7500}});
 assert.equal(sameTurn.status,409);
 const outsider=await request(appWith(fake.pool,{id:11}),"/api/marketplace/offers/4/respond",{method:"POST",body:{action:"accept"}});
 assert.equal(outsider.status,404);
});

test("expired offer is closed with an audit event and cannot be accepted",async()=>{
 const offer={id:4,buyer_user_id:7,seller_user_id:9,status:"open",last_actor_role:"buyer",current_price_minor:8000,list_price_minor:10000,quantity:1,currency:"RWF",expires_at:"2026-12-19T00:00:00.000Z"};
 const fake=fakePool({product:{price_minor:10000,stock_quantity:5,active:true},offer});
 const r=await request(appWith(fake.pool,{id:9}),"/api/marketplace/offers/4/respond",{method:"POST",body:{action:"accept"}});
 assert.equal(r.status,410);assert.equal(fake.state.status,"expired");
});
