"use strict";
const express = require("express");
const { getRevenuePolicy, calculateCustomerPrice } = require("../core/revenue-pricing");
const CURRENCIES = new Set(["RWF","USD","EUR","GBP","UGX","KES","TZS","NGN","ZAR"]);

async function ensureUsageBillingSchema(pool) {
  const sql = [
    "CREATE TABLE IF NOT EXISTS usage_wallets (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')), balance_minor BIGINT NOT NULL DEFAULT 0 CHECK (balance_minor >= 0), created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (user_id,currency))",
    "CREATE TABLE IF NOT EXISTS usage_wallet_ledger (id BIGSERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, currency TEXT NOT NULL, amount_minor BIGINT NOT NULL, entry_type TEXT NOT NULL CHECK (entry_type IN ('verified_topup','usage_charge','usage_refund','admin_adjustment')), idempotency_key TEXT NOT NULL, reference TEXT, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE (user_id,idempotency_key))",
    "CREATE INDEX IF NOT EXISTS idx_usage_wallet_ledger_user_created ON usage_wallet_ledger(user_id,created_at DESC)",
    "CREATE TABLE IF NOT EXISTS usage_events (id BIGSERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, request_id TEXT NOT NULL, service TEXT NOT NULL, currency TEXT NOT NULL, units BIGINT NOT NULL CHECK (units > 0), internal_cost_minor BIGINT NOT NULL CHECK (internal_cost_minor >= 0), customer_price_minor BIGINT NOT NULL CHECK (customer_price_minor >= 0), status TEXT NOT NULL DEFAULT 'charged' CHECK (status IN ('charged','refunded')), metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, refunded_at TIMESTAMPTZ, UNIQUE (user_id,request_id))",
    "CREATE INDEX IF NOT EXISTS idx_usage_events_user_created ON usage_events(user_id,created_at DESC)"
  ].join(";");
  await pool.query(sql);
}
function safeId(value) { const id=Number(value); return Number.isSafeInteger(id)&&id>0?id:null; }
function safeText(value,max=128) { const s=String(value??"").trim(); return s&&s.length<=max?s:null; }
function safeMinor(value,allowZero=true) { return Number.isSafeInteger(value)&&value>=(allowZero?0:1)?value:null; }
function safeDatabaseMinor(value) { const amount=Number(value); return Number.isSafeInteger(amount)&&amount>=0?amount:null; }

async function getWallet({pool,userId,currency="RWF"}={}) {
  const id=safeId(userId), code=String(currency||"RWF").toUpperCase();
  if(!pool||!id||!CURRENCIES.has(code)) throw new Error("Valid user, pool and currency required.");
  await pool.query("INSERT INTO usage_wallets (user_id,currency) VALUES ($1,$2) ON CONFLICT (user_id,currency) DO NOTHING",[id,code]);
  const result=await pool.query("SELECT currency,balance_minor,created_at,updated_at FROM usage_wallets WHERE user_id=$1 AND currency=$2",[id,code]);
  if(!result.rows[0]) throw new Error("Wallet could not be loaded.");
  const row=result.rows[0];
  const balanceMinor=safeDatabaseMinor(row.balance_minor);
  if(balanceMinor===null) throw new Error("Wallet balance exceeds the supported safe integer range.");
  return {currency:row.currency,balanceMinor,createdAt:row.created_at,updatedAt:row.updated_at};
}

// Internal-only: internalCostMinor must come from trusted server-side provider metering, never from a browser.
async function chargeUsage({pool,userId,requestId,service,currency="RWF",units=1,internalCostMinor,metadata={},policy=getRevenuePolicy()}={}) {
  const id=safeId(userId), request=safeText(requestId), serviceName=safeText(service,80), code=String(currency||"RWF").toUpperCase(), cost=safeMinor(internalCostMinor);
  if(request && request.length < 8) return {success:false,code:"USAGE_INPUT_INVALID"};
  if(!pool||typeof pool.connect!=="function"||!id||!request||request.length<8||!serviceName||!CURRENCIES.has(code)||!Number.isSafeInteger(units)||units<1||units>1000000000||cost===null) return {success:false,code:"USAGE_INPUT_INVALID"};
  const price=calculateCustomerPrice(cost,policy);
  if(price===null) return {success:false,code:"REVENUE_POLICY_INVALID"};
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted=await client.query("INSERT INTO usage_events (user_id,request_id,service,currency,units,internal_cost_minor,customer_price_minor,metadata) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT (user_id,request_id) DO NOTHING RETURNING id",[id,request,serviceName,code,units,cost,price,JSON.stringify(metadata&&typeof metadata==="object"&&!Array.isArray(metadata)?metadata:{})]);
    if(!inserted.rows.length) {
      const existing=await client.query("SELECT id,status,service,units,internal_cost_minor,customer_price_minor,currency FROM usage_events WHERE user_id=$1 AND request_id=$2 FOR UPDATE",[id,request]);
      const event=existing.rows[0];
      if(!event) { await client.query("ROLLBACK"); return {success:false,code:"USAGE_EVENT_REPLAY_NOT_FOUND"}; }
      const sameRequest=event.service===serviceName && Number(event.units)===units && Number(event.internal_cost_minor)===cost && Number(event.customer_price_minor)===price && event.currency===code;
      if(!sameRequest) { await client.query("ROLLBACK"); return {success:false,code:"IDEMPOTENCY_KEY_REUSED"}; }
      await client.query("COMMIT");
      return {success:true,idempotent:true,event};
    }
    const debited=await client.query("UPDATE usage_wallets SET balance_minor=balance_minor-$3,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND currency=$2 AND balance_minor >= $3 RETURNING balance_minor",[id,code,price]);
    if(!debited.rows.length) { await client.query("ROLLBACK"); return {success:false,code:"INSUFFICIENT_CREDITS"}; }
    await client.query("INSERT INTO usage_wallet_ledger (user_id,currency,amount_minor,entry_type,idempotency_key,reference,metadata) VALUES ($1,$2,$3,'usage_charge',$4,$5,$6::jsonb)",[id,code,-price,"usage:"+request,request,JSON.stringify({service:serviceName,units,internalCostMinor:cost})]);
    const balance=safeDatabaseMinor(debited.rows[0].balance_minor);
    if(balance===null) { await client.query("ROLLBACK"); return {success:false,code:"WALLET_BALANCE_OUT_OF_RANGE"}; }
    await client.query("COMMIT");
    return {success:true,idempotent:false,chargedMinor:price,internalCostMinor:cost,balanceMinor:balance,currency:code};
  } catch(error) { try{await client.query("ROLLBACK");}catch{} throw error; }
  finally { client.release(); }
}

// Only a verified provider webhook may call this function. Never use browser redirect parameters as payment proof.
async function creditWalletFromVerifiedPayment({pool,userId,currency="RWF",amountMinor,provider,paymentReference,providerVerified=false,metadata={}}={}) {
  const id=safeId(userId), code=String(currency||"RWF").toUpperCase(), amount=safeMinor(amountMinor,false), providerName=safeText(provider,40), reference=safeText(paymentReference,180);
  if(providerVerified!==true) return {success:false,code:"PAYMENT_NOT_VERIFIED"};
  if(!pool||typeof pool.connect!=="function"||!id||!CURRENCIES.has(code)||amount===null||!providerName||!reference) return {success:false,code:"TOPUP_INPUT_INVALID"};
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const entry=await client.query("INSERT INTO usage_wallet_ledger (user_id,currency,amount_minor,entry_type,idempotency_key,reference,metadata) VALUES ($1,$2,$3,'verified_topup',$4,$5,$6::jsonb) ON CONFLICT (user_id,idempotency_key) DO NOTHING RETURNING id",[id,code,amount,"topup:"+providerName+":"+reference,reference,JSON.stringify({provider:providerName,...(metadata&&typeof metadata==="object"&&!Array.isArray(metadata)?metadata:{})})]);
    if(!entry.rows.length) { await client.query("COMMIT"); return {success:true,idempotent:true}; }
    const wallet=await client.query("INSERT INTO usage_wallets (user_id,currency,balance_minor) VALUES ($1,$2,$3) ON CONFLICT (user_id,currency) DO UPDATE SET balance_minor=usage_wallets.balance_minor+EXCLUDED.balance_minor,updated_at=CURRENT_TIMESTAMP RETURNING balance_minor",[id,code,amount]);
    const balance=safeDatabaseMinor(wallet.rows[0].balance_minor);
    if(balance===null) { await client.query("ROLLBACK"); return {success:false,code:"WALLET_BALANCE_OUT_OF_RANGE"}; }
    await client.query("COMMIT");
    return {success:true,idempotent:false,creditedMinor:amount,balanceMinor:balance,currency:code};
  } catch(error) { try{await client.query("ROLLBACK");}catch{} throw error; }
  finally { client.release(); }
}


async function refundUsage({pool,userId,requestId,reason="provider_refund"}={}) {
  const id=safeId(userId), request=safeText(requestId), note=safeText(reason,160)||"provider_refund";
  if(!pool||typeof pool.connect!=="function"||!id||!request) return {success:false,code:"REFUND_INPUT_INVALID"};
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const selected=await client.query("SELECT id,currency,customer_price_minor,status FROM usage_events WHERE user_id=$1 AND request_id=$2 FOR UPDATE",[id,request]);
    if(!selected.rows.length) { await client.query("ROLLBACK"); return {success:false,code:"USAGE_EVENT_NOT_FOUND"}; }
    const event=selected.rows[0];
    if(event.status==="refunded") { await client.query("COMMIT"); return {success:true,idempotent:true}; }
    const amount=safeDatabaseMinor(event.customer_price_minor);
    if(amount===null) { await client.query("ROLLBACK"); return {success:false,code:"REFUND_AMOUNT_INVALID"}; }
    await client.query("INSERT INTO usage_wallet_ledger (user_id,currency,amount_minor,entry_type,idempotency_key,reference,metadata) VALUES ($1,$2,$3,'usage_refund',$4,$5,$6::jsonb)",[id,event.currency,amount,"refund:"+request,request,JSON.stringify({reason:note})]);
    const wallet=await client.query("INSERT INTO usage_wallets (user_id,currency,balance_minor) VALUES ($1,$2,$3) ON CONFLICT (user_id,currency) DO UPDATE SET balance_minor=usage_wallets.balance_minor+EXCLUDED.balance_minor,updated_at=CURRENT_TIMESTAMP RETURNING balance_minor",[id,event.currency,amount]);
    const balance=safeDatabaseMinor(wallet.rows[0].balance_minor);
    if(balance===null) { await client.query("ROLLBACK"); return {success:false,code:"WALLET_BALANCE_OUT_OF_RANGE"}; }
    await client.query("UPDATE usage_events SET status='refunded',refunded_at=CURRENT_TIMESTAMP WHERE id=$1",[event.id]);
    await client.query("COMMIT");
    return {success:true,idempotent:false,refundedMinor:amount,balanceMinor:balance,currency:event.currency};
  } catch(error) { try{await client.query("ROLLBACK");}catch{} throw error; }
  finally { client.release(); }
}

function createUsageBillingRouter({pool,authenticateToken}={}) {
  if(!pool||typeof pool.query!=="function") throw new Error("Usage billing router requires a database pool.");
  if(typeof authenticateToken!=="function") throw new Error("Usage billing router requires authentication middleware.");
  const router=express.Router();
  router.get("/wallet",authenticateToken,async(req,res)=>{
    try {
      const wallet=await getWallet({pool,userId:req.user?.id,currency:req.query.currency||"RWF"});
      const [ledger,usage]=await Promise.all([
        pool.query("SELECT id,amount_minor,entry_type,reference,created_at FROM usage_wallet_ledger WHERE user_id=$1 AND currency=$2 ORDER BY created_at DESC,id DESC LIMIT 50",[req.user.id,wallet.currency]),
        pool.query("SELECT id,request_id,service,currency,units,internal_cost_minor,customer_price_minor,status,created_at,refunded_at FROM usage_events WHERE user_id=$1 AND currency=$2 ORDER BY created_at DESC,id DESC LIMIT 50",[req.user.id,wallet.currency])
      ]);
      return res.json({success:true,wallet,ledger:ledger.rows,usage:usage.rows});
    } catch(error) { return res.status(400).json({success:false,error:"Could not load wallet.",code:"WALLET_READ_FAILED"}); }
  });
  return router;
}
module.exports={CURRENCIES,ensureUsageBillingSchema,getWallet,chargeUsage,creditWalletFromVerifiedPayment,refundUsage,createUsageBillingRouter};
