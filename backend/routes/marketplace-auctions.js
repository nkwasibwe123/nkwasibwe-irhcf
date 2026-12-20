"use strict";
const express=require("express");
const MAX_AUCTION_DAYS=30;
const ANTI_SNIPE_WINDOW_MS=60000;
const MAX_ANTI_SNIPE_EXTENSIONS=5;

function ensureMarketplaceAuctionsSchema(pool){
 if(!pool||typeof pool.query!=="function")throw new TypeError("A PostgreSQL pool is required.");
 return pool.query(`
  CREATE TABLE IF NOT EXISTS marketplace_auctions(
   id BIGSERIAL PRIMARY KEY,
   product_id BIGINT NOT NULL REFERENCES commerce_products(id) ON DELETE CASCADE,
   seller_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   currency TEXT NOT NULL,
   starting_price_minor BIGINT NOT NULL CHECK(starting_price_minor>0),
   reserve_price_minor BIGINT CHECK(reserve_price_minor IS NULL OR reserve_price_minor>=starting_price_minor),
   min_increment_minor BIGINT NOT NULL CHECK(min_increment_minor>0),
   current_high_bid_minor BIGINT,
   highest_bidder_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
   starts_at TIMESTAMPTZ NOT NULL,
   ends_at TIMESTAMPTZ NOT NULL,
   anti_snipe_extensions INTEGER NOT NULL DEFAULT 0 CHECK(anti_snipe_extensions BETWEEN 0 AND 5),
   status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','live','ended','cancelled')),
   created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
   updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
   CHECK(ends_at>starts_at)
  );
  CREATE INDEX IF NOT EXISTS idx_marketplace_auctions_status_ends ON marketplace_auctions(status,ends_at);
  CREATE INDEX IF NOT EXISTS idx_marketplace_auctions_seller ON marketplace_auctions(seller_user_id,created_at DESC);
  CREATE TABLE IF NOT EXISTS marketplace_auction_bids(
   id BIGSERIAL PRIMARY KEY,
   auction_id BIGINT NOT NULL REFERENCES marketplace_auctions(id) ON DELETE CASCADE,
   bidder_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
   created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_marketplace_auction_bids_history ON marketplace_auction_bids(auction_id,created_at DESC);
 `);
}

function createMarketplaceAuctionsRouter({pool,authenticateToken,now=()=>new Date()}={}){
 if(!pool||typeof pool.query!=="function"||typeof pool.connect!=="function")throw new TypeError("A PostgreSQL pool with connect() is required.");
 if(typeof authenticateToken!=="function")throw new TypeError("Authentication middleware is required.");
 const router=express.Router();router.use(authenticateToken);
 router.post("/auctions",async(req,res)=>{
  const productId=Number(req.body?.productId),starting=Number(req.body?.startingPriceMinor),increment=Number(req.body?.minIncrementMinor),reserve=req.body?.reservePriceMinor==null||req.body?.reservePriceMinor===""?null:Number(req.body.reservePriceMinor);
  const startsAt=new Date(req.body?.startsAt||now()),endsAt=new Date(req.body?.endsAt||"");
  const duration=endsAt.getTime()-startsAt.getTime();
  if(!Number.isSafeInteger(productId)||productId<1||!Number.isSafeInteger(starting)||starting<1||!Number.isSafeInteger(increment)||increment<1||
    (reserve!==null&&(!Number.isSafeInteger(reserve)||reserve<starting))||!Number.isFinite(startsAt.getTime())||!Number.isFinite(endsAt.getTime())||
    startsAt<new Date(now().getTime()-60000)||startsAt>new Date(now().getTime()+MAX_AUCTION_DAYS*86400000)||duration<3600000||duration>MAX_AUCTION_DAYS*86400000){
   return res.status(400).json({success:false,code:"AUCTION_INPUT_INVALID",error:"Enter a valid product, prices and an auction duration between 1 hour and 30 days."});
  }
  try{
   const product=await pool.query("SELECT p.id,p.price_minor,p.currency,p.stock_quantity,p.seller_user_id,p.active,s.status AS seller_status FROM commerce_products p JOIN commerce_sellers s ON s.user_id=p.seller_user_id WHERE p.id=$1 LIMIT 1",[productId]);
   const p=product.rows[0];
   if(!p||!p.active||p.seller_status!=="approved"||String(p.seller_user_id)!==String(req.user.id))return res.status(403).json({success:false,code:"AUCTION_SELLER_PRODUCT_REQUIRED",error:"Only the approved owner of an active product can create its auction."});
   if(Number(p.stock_quantity)<1)return res.status(409).json({success:false,code:"AUCTION_NO_STOCK",error:"The product has no available stock."});
   if(starting>Number(p.price_minor))return res.status(400).json({success:false,code:"AUCTION_START_ABOVE_LIST",error:"Starting price cannot exceed the current listed price."});
   const result=await pool.query("INSERT INTO marketplace_auctions(product_id,seller_user_id,currency,starting_price_minor,reserve_price_minor,min_increment_minor,starts_at,ends_at,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $7<=CURRENT_TIMESTAMP THEN 'live' ELSE 'scheduled' END) RETURNING id,product_id,seller_user_id,currency,starting_price_minor,reserve_price_minor,min_increment_minor,starts_at,ends_at,status",[productId,req.user.id,p.currency,starting,reserve,increment,startsAt,endsAt]);
   return res.status(201).json({success:true,auction:result.rows[0]});
  }catch{return res.status(500).json({success:false,code:"AUCTION_CREATE_FAILED",error:"Could not create the auction."});}
 });
 router.get("/auctions",async(req,res)=>{
  try{
   await pool.query("UPDATE marketplace_auctions SET status='ended',updated_at=CURRENT_TIMESTAMP WHERE status IN ('scheduled','live') AND ends_at<=CURRENT_TIMESTAMP");
   const result=await pool.query("SELECT a.id,a.product_id,p.name AS product_name,a.seller_user_id,a.currency,a.starting_price_minor,a.min_increment_minor,a.current_high_bid_minor,a.highest_bidder_user_id,a.starts_at,a.ends_at,a.anti_snipe_extensions,(a.reserve_price_minor IS NOT NULL) AS has_reserve,(a.seller_user_id=$1) AS can_manage,CASE WHEN a.status='cancelled' THEN 'cancelled' WHEN a.ends_at<=CURRENT_TIMESTAMP THEN 'ended' WHEN a.starts_at>CURRENT_TIMESTAMP THEN 'scheduled' ELSE 'live' END AS status,(a.reserve_price_minor IS NULL OR a.current_high_bid_minor>=a.reserve_price_minor) AS reserve_met FROM marketplace_auctions a JOIN commerce_products p ON p.id=a.product_id WHERE a.status<>'cancelled' ORDER BY a.ends_at ASC LIMIT 100",[req.user.id]);
   return res.json({success:true,auctions:result.rows.map(({highest_bidder_user_id,...a})=>({...a,has_bids:a.current_high_bid_minor!=null}))});
  }catch{return res.status(500).json({success:false,code:"AUCTION_LIST_FAILED",error:"Could not load auctions."});}
 });
 router.post("/auctions/:auctionId/cancel",async(req,res)=>{
  const id=Number(req.params.auctionId);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,code:"AUCTION_ID_INVALID",error:"Invalid auction."});
  const client=await pool.connect();
  try{
   await client.query("BEGIN");
   const result=await client.query("SELECT id,seller_user_id,status,highest_bidder_user_id,ends_at FROM marketplace_auctions WHERE id=$1 FOR UPDATE",[id]);
   const auction=result.rows[0];
   if(!auction||String(auction.seller_user_id)!==String(req.user.id)){await client.query("ROLLBACK");return res.status(404).json({success:false,code:"AUCTION_NOT_FOUND",error:"Auction not found."});}
   if(auction.status==="cancelled"||new Date(auction.ends_at)<=now()){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"AUCTION_NOT_CANCELLABLE",error:"This auction is already closed."});}
   if(auction.highest_bidder_user_id!=null){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"AUCTION_HAS_BIDS",error:"An auction with bids cannot be cancelled by the seller."});}
   await client.query("UPDATE marketplace_auctions SET status='cancelled',updated_at=CURRENT_TIMESTAMP WHERE id=$1",[id]);
   await client.query("COMMIT");return res.json({success:true,auction:{id,status:"cancelled"}});
  }catch{try{await client.query("ROLLBACK");}catch{}return res.status(500).json({success:false,code:"AUCTION_CANCEL_FAILED",error:"Could not cancel the auction."});}
  finally{client.release();}
 });
 router.get("/auctions/:auctionId/bids",async(req,res)=>{
  const id=Number(req.params.auctionId);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,code:"AUCTION_ID_INVALID",error:"Invalid auction."});
  try{
   const exists=await pool.query("SELECT id FROM marketplace_auctions WHERE id=$1 AND status<>'cancelled'",[id]);if(!exists.rows.length)return res.status(404).json({success:false,code:"AUCTION_NOT_FOUND",error:"Auction not found."});
   const result=await pool.query("SELECT amount_minor,created_at FROM marketplace_auction_bids WHERE auction_id=$1 ORDER BY amount_minor DESC,created_at ASC LIMIT 100",[id]);
   return res.json({success:true,bids:result.rows});
  }catch{return res.status(500).json({success:false,code:"AUCTION_BIDS_FAILED",error:"Could not load bid history."});}
 });
 router.post("/auctions/:auctionId/bids",async(req,res)=>{
  const id=Number(req.params.auctionId),amount=Number(req.body?.amountMinor);
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(amount)||amount<1)return res.status(400).json({success:false,code:"AUCTION_BID_INPUT_INVALID",error:"Enter a valid auction and positive bid amount."});
  const client=await pool.connect();
  try{
   await client.query("BEGIN");
   const locked=await client.query("SELECT a.*,p.active,p.stock_quantity,s.status AS seller_status FROM marketplace_auctions a JOIN commerce_products p ON p.id=a.product_id JOIN commerce_sellers s ON s.user_id=a.seller_user_id WHERE a.id=$1 FOR UPDATE OF a",[id]);
   const auction=locked.rows[0];
   if(!auction||auction.status==="cancelled"){await client.query("ROLLBACK");return res.status(404).json({success:false,code:"AUCTION_NOT_FOUND",error:"Auction not found."});}
   if(String(auction.seller_user_id)===String(req.user.id)){await client.query("ROLLBACK");return res.status(403).json({success:false,code:"AUCTION_SELF_BID_FORBIDDEN",error:"Sellers cannot bid on their own auctions."});}
   const current=now();
   if(new Date(auction.ends_at)<=current){await client.query("UPDATE marketplace_auctions SET status='ended',updated_at=CURRENT_TIMESTAMP WHERE id=$1",[id]);await client.query("COMMIT");return res.status(410).json({success:false,code:"AUCTION_ENDED",error:"This auction has ended."});}
   if(new Date(auction.starts_at)>current){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"AUCTION_NOT_STARTED",error:"This auction has not started yet."});}
   if(auction.active!==true||auction.seller_status!=="approved"||Number(auction.stock_quantity)<1){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"AUCTION_PRODUCT_UNAVAILABLE",error:"The product or seller is no longer eligible."});}
   if(String(auction.highest_bidder_user_id||"")===String(req.user.id)){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"AUCTION_ALREADY_HIGHEST_BIDDER",error:"You are already the highest bidder."});}
   const minimum=auction.current_high_bid_minor==null?Number(auction.starting_price_minor):Number(auction.current_high_bid_minor)+Number(auction.min_increment_minor);
   if(amount<minimum){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"AUCTION_BID_TOO_LOW",error:"Your bid must be at least "+minimum+" minor units."});}
   const extended=Number(auction.anti_snipe_extensions)<MAX_ANTI_SNIPE_EXTENSIONS&&(new Date(auction.ends_at).getTime()-current.getTime()<=ANTI_SNIPE_WINDOW_MS);
   const update=await client.query("UPDATE marketplace_auctions SET current_high_bid_minor=$2,highest_bidder_user_id=$3,status='live',ends_at=CASE WHEN $4 THEN ends_at+INTERVAL '60 seconds' ELSE ends_at END,anti_snipe_extensions=anti_snipe_extensions+CASE WHEN $4 THEN 1 ELSE 0 END,updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING id,current_high_bid_minor,ends_at,anti_snipe_extensions",[id,amount,req.user.id,extended]);
   await client.query("INSERT INTO marketplace_auction_bids(auction_id,bidder_user_id,amount_minor) VALUES($1,$2,$3)",[id,req.user.id,amount]);
   await client.query("COMMIT");
   return res.status(201).json({success:true,bid:{auctionId:id,amountMinor:amount},auction:update.rows[0],antiSnipingExtended:extended,notice:"Bid recorded. No payment has been collected; winner settlement and order creation are not enabled yet."});
  }catch(error){try{await client.query("ROLLBACK");}catch{}return res.status(500).json({success:false,code:"AUCTION_BID_FAILED",error:"Could not place your bid."});}
  finally{client.release();}
 });
 return router;
}
module.exports={ensureMarketplaceAuctionsSchema,createMarketplaceAuctionsRouter,MAX_AUCTION_DAYS,ANTI_SNIPE_WINDOW_MS,MAX_ANTI_SNIPE_EXTENSIONS};
