"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {ensureUsageBillingSchema,getWallet,chargeUsage,creditWalletFromVerifiedPayment}=require("./usage-billing");

test("wallet schema creates wallet, ledger and idempotent usage events",async()=>{
 const calls=[];
 await ensureUsageBillingSchema({async query(sql){calls.push(sql);return{rows:[]};}});
 assert.equal(calls.length,1);
 assert.match(calls[0],/CREATE TABLE IF NOT EXISTS usage_wallets/);
 assert.match(calls[0],/CREATE TABLE IF NOT EXISTS usage_wallet_ledger/);
 assert.match(calls[0],/UNIQUE \(user_id,idempotency_key\)/);
 assert.match(calls[0],/CREATE TABLE IF NOT EXISTS usage_events/);
 assert.match(calls[0],/UNIQUE \(user_id,request_id\)/);
});
test("wallet read creates a zero balance wallet for the authenticated user",async()=>{
 const calls=[];
 const pool={async query(sql,params){calls.push({sql,params});if(sql.startsWith("SELECT"))return{rows:[{currency:"RWF",balance_minor:"2500"}]};return{rows:[]};}};
 const result=await getWallet({pool,userId:9});
 assert.equal(result.balanceMinor,2500);
 assert.deepEqual(calls[0].params,[9,"RWF"]);
 await assert.rejects(()=>getWallet({pool,userId:0}));
});
test("usage charge debits wallet and records ledger atomically",async()=>{
 const calls=[];
 const client={async query(sql,params){calls.push({sql,params});if(sql.startsWith("INSERT INTO usage_events"))return{rows:[{id:12}]};if(sql.startsWith("UPDATE usage_wallets"))return{rows:[{balance_minor:"4000"}]};return{rows:[]};},release(){calls.push({sql:"RELEASE"});}};
 const result=await chargeUsage({pool:{async connect(){return client;}},userId:4,requestId:"req-00000001",service:"chat",internalCostMinor:100});
 assert.equal(result.success,true);assert.equal(result.chargedMinor,500);assert.equal(result.balanceMinor,4000);
 assert.equal(calls[0].sql,"BEGIN");assert.ok(calls.some(x=>x.sql.startsWith("INSERT INTO usage_wallet_ledger")));
 assert.equal(calls.at(-2).sql,"COMMIT");assert.equal(calls.at(-1).sql,"RELEASE");
});
test("duplicate request id cannot debit twice",async()=>{
 const calls=[];
 const client={async query(sql){calls.push(sql);if(sql.startsWith("INSERT INTO usage_events"))return{rows:[]};if(sql.startsWith("SELECT id,status"))return{rows:[{id:3,status:"charged",service:"chat",units:1,internal_cost_minor:"100",customer_price_minor:"500",currency:"RWF"}]};return{rows:[]};},release(){}};
 const result=await chargeUsage({pool:{async connect(){return client;}},userId:4,requestId:"req-00000002",service:"chat",internalCostMinor:100});
 assert.equal(result.idempotent,true);assert.equal(calls.some(sql=>sql.startsWith("UPDATE usage_wallets")),false);assert.equal(calls.at(-1),"COMMIT");
});
test("insufficient credits roll back pending usage and ledger",async()=>{
 const calls=[];
 const client={async query(sql){calls.push(sql);if(sql.startsWith("INSERT INTO usage_events"))return{rows:[{id:5}]};if(sql.startsWith("UPDATE usage_wallets"))return{rows:[]};return{rows:[]};},release(){}};
 const result=await chargeUsage({pool:{async connect(){return client;}},userId:4,requestId:"req-00000003",service:"image",internalCostMinor:100});
 assert.equal(result.code,"INSUFFICIENT_CREDITS");assert.equal(calls.at(-1),"ROLLBACK");assert.equal(calls.some(sql=>sql.startsWith("INSERT INTO usage_wallet_ledger")),false);
});
test("invalid usage input fails closed before opening a transaction",async()=>{
 let connections=0;const pool={async connect(){connections++;throw Error("must not connect");}};
 assert.equal((await chargeUsage({pool,userId:1,requestId:"req-00000004",service:"chat",internalCostMinor:-1})).code,"USAGE_INPUT_INVALID");
 assert.equal((await chargeUsage({pool,userId:1,requestId:"x",service:"chat",internalCostMinor:2})).code,"USAGE_INPUT_INVALID");
 assert.equal(connections,0);
});
test("wallet top-up requires verified payment and deduplicates provider references",async()=>{
 let calls=0;
 const client={async query(sql){calls++;if(sql.startsWith("INSERT INTO usage_wallet_ledger"))return{rows:[{id:2}]};if(sql.startsWith("INSERT INTO usage_wallets"))return{rows:[{balance_minor:"3000"}]};return{rows:[]};},release(){}};
 const pool={async connect(){return client;}};
 assert.equal((await creditWalletFromVerifiedPayment({pool,userId:1,amountMinor:3000,provider:"flutterwave",paymentReference:"tx-1"})).code,"PAYMENT_NOT_VERIFIED");
 assert.equal(calls,0);
 const result=await creditWalletFromVerifiedPayment({pool,userId:1,amountMinor:3000,provider:"flutterwave",paymentReference:"tx-1",providerVerified:true});
 assert.equal(result.creditedMinor,3000);assert.equal(result.balanceMinor,3000);
});


test("usage refund restores wallet once and marks the event refunded",async()=>{
 const calls=[];
 const client={async query(sql){calls.push(sql);if(sql.startsWith("SELECT id,currency"))return{rows:[{id:7,currency:"RWF",customer_price_minor:"500",status:"charged"}]};if(sql.startsWith("INSERT INTO usage_wallets"))return{rows:[{balance_minor:"1500"}]};return{rows:[]};},release(){}};
 const result=await require("./usage-billing").refundUsage({pool:{async connect(){return client;}},userId:4,requestId:"req-00000005",reason:"provider_refund"});
 assert.equal(result.success,true);assert.equal(result.refundedMinor,500);assert.equal(result.balanceMinor,1500);
 assert.ok(calls.some(sql=>sql.startsWith("UPDATE usage_events SET status='refunded'")));
 assert.equal(calls.at(-1),"COMMIT");
});
test("repeated refund does not credit wallet twice",async()=>{
 const calls=[];
 const client={async query(sql){calls.push(sql);if(sql.startsWith("SELECT id,currency"))return{rows:[{id:7,currency:"RWF",customer_price_minor:"500",status:"refunded"}]};return{rows:[]};},release(){}};
 const result=await require("./usage-billing").refundUsage({pool:{async connect(){return client;}},userId:4,requestId:"req-00000005"});
 assert.equal(result.idempotent,true);assert.equal(calls.some(sql=>sql.startsWith("INSERT INTO usage_wallet_ledger")),false);assert.equal(calls.at(-1),"COMMIT");
});

test("reusing a usage request id with different service or cost is rejected",async()=>{
 const calls=[];
 const client={async query(sql){calls.push(sql);if(sql.startsWith("INSERT INTO usage_events"))return{rows:[]};if(sql.startsWith("SELECT id,status"))return{rows:[{id:3,status:"charged",service:"chat",units:1,internal_cost_minor:"100",customer_price_minor:"500",currency:"RWF"}]};return{rows:[]};},release(){}};
 const result=await chargeUsage({pool:{async connect(){return client;}},userId:4,requestId:"req-00000009",service:"image",internalCostMinor:100});
 assert.equal(result.success,false);assert.equal(result.code,"IDEMPOTENCY_KEY_REUSED");assert.equal(calls.at(-1),"ROLLBACK");
});
