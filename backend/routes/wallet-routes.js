"use strict";
const express=require("express");
const {WalletService}=require("../core/wallet-service");
function createWalletRouter({pool,authenticateToken}={}){
 if(!pool?.query||typeof authenticateToken!=="function")throw Error("Wallet routes require database and authentication.");
 const router=express.Router(),wallet=new WalletService(pool);
 router.get("/balance",authenticateToken,async(req,res)=>{try{return res.json({success:true,balance:await wallet.getBalance(req.user.id,req.query.currency||"RWF")});}catch{return res.status(400).json({success:false,code:"WALLET_BALANCE_FAILED",error:"Could not load wallet balance."});}});
 router.get("/ledger",authenticateToken,async(req,res)=>{try{return res.json({success:true,entries:await wallet.listLedger(req.user.id,{currency:req.query.currency||"RWF",limit:req.query.limit,offset:req.query.offset})});}catch{return res.status(400).json({success:false,code:"WALLET_LEDGER_FAILED",error:"Could not load wallet history."});}});
 router.get("/usage",authenticateToken,async(req,res)=>{try{const limit=Math.min(100,Math.max(1,Math.trunc(Number(req.query.limit)||30)));const r=await pool.query("SELECT id,service,operation,provider,currency,internal_cost_minor::text,customer_price_minor::text,status,idempotency_key,created_at FROM usage_events WHERE user_id=$1 ORDER BY id DESC LIMIT $2",[req.user.id,limit]);return res.json({success:true,usage:r.rows});}catch{return res.status(500).json({success:false,code:"WALLET_USAGE_FAILED",error:"Could not load usage history."});}});
 return router;
}
module.exports={createWalletRouter};