"use strict";
const express=require("express");
function ensureMarketplaceCustomSchema(pool){
 if(!pool||typeof pool.query!=="function")throw new TypeError("A PostgreSQL pool is required.");
 return pool.query(`
  CREATE TABLE IF NOT EXISTS marketplace_custom_requests(
   id BIGSERIAL PRIMARY KEY,
   product_id BIGINT NOT NULL REFERENCES commerce_products(id) ON DELETE CASCADE,
   buyer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   seller_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 5 AND 120),
   details TEXT NOT NULL CHECK(length(trim(details)) BETWEEN 20 AND 3000),
   quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 1000000),
   needed_by DATE,
   currency TEXT NOT NULL,
   quote_price_minor BIGINT CHECK(quote_price_minor IS NULL OR quote_price_minor>0),
   lead_time_days INTEGER CHECK(lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 3650),
   seller_notes TEXT NOT NULL DEFAULT '' CHECK(length(seller_notes)<=2000),
   status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','quoted','accepted','declined','cancelled')),
   created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
   updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_marketplace_custom_buyer ON marketplace_custom_requests(buyer_user_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_marketplace_custom_seller ON marketplace_custom_requests(seller_user_id,status,created_at DESC);
 `);
}
function createMarketplaceCustomRouter({pool,authenticateToken,now=()=>new Date()}={}){
 if(!pool||typeof pool.query!=="function")throw new TypeError("A PostgreSQL pool is required.");
 if(typeof authenticateToken!=="function")throw new TypeError("Authentication middleware is required.");
 const router=express.Router();router.use(authenticateToken);
 router.post("/custom-requests",async(req,res)=>{
  const productId=Number(req.body?.productId),quantity=Number(req.body?.quantity),title=String(req.body?.title||"").trim().slice(0,120),details=String(req.body?.details||"").trim().slice(0,3000),neededBy=req.body?.neededBy?String(req.body.neededBy).slice(0,10):null;
  const date=neededBy?new Date(neededBy+"T00:00:00.000Z"):null;
  if(!Number.isSafeInteger(productId)||productId<1||!Number.isSafeInteger(quantity)||quantity<1||quantity>1000000||title.length<5||details.length<20||(neededBy&&(!/^\d{4}-\d{2}-\d{2}$/.test(neededBy)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==neededBy||date<=new Date(now().toISOString().slice(0,10)+"T00:00:00.000Z")))){
   return res.status(400).json({success:false,code:"CUSTOM_REQUEST_INPUT_INVALID",error:"Enter a valid product, request title, customization details, quantity and future needed-by date."});
  }
  try{
   const product=await pool.query("SELECT p.id,p.currency,p.seller_user_id,p.active,s.status AS seller_status FROM commerce_products p JOIN commerce_sellers s ON s.user_id=p.seller_user_id WHERE p.id=$1 LIMIT 1",[productId]);
   const p=product.rows[0];if(!p||!p.active||p.seller_status!=="approved")return res.status(404).json({success:false,code:"CUSTOM_PRODUCT_UNAVAILABLE",error:"This product is not available for custom requests."});
   if(String(p.seller_user_id)===String(req.user.id))return res.status(403).json({success:false,code:"CUSTOM_OWN_PRODUCT",error:"You cannot request customization from your own seller account."});
   const result=await pool.query("INSERT INTO marketplace_custom_requests(product_id,buyer_user_id,seller_user_id,title,details,quantity,needed_by,currency) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,product_id,buyer_user_id,seller_user_id,title,details,quantity,needed_by,currency,status,created_at",[productId,req.user.id,p.seller_user_id,title,details,quantity,neededBy,p.currency]);
   return res.status(201).json({success:true,request:result.rows[0]});
  }catch{return res.status(500).json({success:false,code:"CUSTOM_REQUEST_CREATE_FAILED",error:"Could not submit the custom order request."});}
 });
 router.get("/custom-requests",async(req,res)=>{
  try{
   const result=await pool.query("SELECT r.id,r.product_id,p.name AS product_name,r.buyer_user_id,r.seller_user_id,s.shop_name AS seller_name,r.title,r.details,r.quantity,r.needed_by,r.currency,r.quote_price_minor,r.lead_time_days,r.seller_notes,r.status,r.created_at,r.updated_at,CASE WHEN r.buyer_user_id=$1 THEN 'buyer' ELSE 'seller' END AS my_role FROM marketplace_custom_requests r JOIN commerce_products p ON p.id=r.product_id JOIN commerce_sellers s ON s.user_id=r.seller_user_id WHERE r.buyer_user_id=$1 OR r.seller_user_id=$1 ORDER BY r.updated_at DESC LIMIT 100",[req.user.id]);
   return res.json({success:true,requests:result.rows});
  }catch{return res.status(500).json({success:false,code:"CUSTOM_REQUEST_LIST_FAILED",error:"Could not load custom order requests."});}
 });
 router.post("/custom-requests/:requestId/quote",async(req,res)=>{
  const id=Number(req.params.requestId),price=Number(req.body?.priceMinor),lead=Number(req.body?.leadTimeDays),notes=String(req.body?.notes||"").trim().slice(0,2000);
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(price)||price<1||!Number.isInteger(lead)||lead<0||lead>3650)return res.status(400).json({success:false,code:"CUSTOM_QUOTE_INPUT_INVALID",error:"Enter a valid total quote price and lead time."});
  try{
   const result=await pool.query("UPDATE marketplace_custom_requests SET quote_price_minor=$3,lead_time_days=$4,seller_notes=$5,status='quoted',updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND seller_user_id=$2 AND status IN ('open','quoted') AND EXISTS(SELECT 1 FROM commerce_products p JOIN commerce_sellers seller ON seller.user_id=p.seller_user_id WHERE p.id=marketplace_custom_requests.product_id AND p.active=TRUE AND seller.status='approved' AND seller.user_id=$2) RETURNING id,quote_price_minor,currency,lead_time_days,seller_notes,status,updated_at",[id,req.user.id,price,lead,notes]);
   if(!result.rows.length)return res.status(404).json({success:false,code:"CUSTOM_QUOTE_NOT_ALLOWED",error:"Request not found, not yours, or no longer open for a quote."});
   return res.json({success:true,request:result.rows[0]});
  }catch{return res.status(500).json({success:false,code:"CUSTOM_QUOTE_FAILED",error:"Could not save the custom quote."});}
 });
 router.post("/custom-requests/:requestId/respond",async(req,res)=>{
  const id=Number(req.params.requestId),action=String(req.body?.action||"").toLowerCase();
  if(!Number.isSafeInteger(id)||id<1||!["accept","decline","cancel"].includes(action))return res.status(400).json({success:false,code:"CUSTOM_RESPONSE_INVALID",error:"Choose accept, decline or cancel."});
  try{
   const buyerAction=action==="cancel"||action==="accept"||action==="decline";
   if(!buyerAction)return res.status(400).json({success:false,code:"CUSTOM_RESPONSE_INVALID",error:"Invalid response."});
   const result=await pool.query("UPDATE marketplace_custom_requests SET status=$3,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND buyer_user_id=$2 AND (($3='cancelled' AND status IN ('open','quoted')) OR ($3='declined' AND status='quoted') OR ($3='accepted' AND status='quoted' AND EXISTS(SELECT 1 FROM commerce_products p JOIN commerce_sellers seller ON seller.user_id=p.seller_user_id WHERE p.id=marketplace_custom_requests.product_id AND p.active=TRUE AND seller.status='approved'))) RETURNING id,status,quote_price_minor,currency,lead_time_days",[id,req.user.id,action==="accept"?"accepted":action==="decline"?"declined":"cancelled"]);
   if(!result.rows.length)return res.status(404).json({success:false,code:"CUSTOM_RESPONSE_NOT_ALLOWED",error:"Request not found, not yours, or no longer awaiting your response."});
   return res.json({success:true,request:result.rows[0],notice:action==="accept"?"Custom terms agreed. This does not create an order or collect payment.":undefined});
  }catch{return res.status(500).json({success:false,code:"CUSTOM_RESPONSE_FAILED",error:"Could not update the custom request."});}
 });
 return router;
}
module.exports={ensureMarketplaceCustomSchema,createMarketplaceCustomRouter};
