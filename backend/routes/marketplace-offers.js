"use strict";

const express = require("express");
const MAX_OFFER_DAYS = 30;

function ensureMarketplaceOffersSchema(pool) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL pool is required.");
  return pool.query(`
    CREATE TABLE IF NOT EXISTS marketplace_offers (
      id BIGSERIAL PRIMARY KEY,
      product_id BIGINT NOT NULL REFERENCES commerce_products(id) ON DELETE CASCADE,
      buyer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      seller_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      currency TEXT NOT NULL,
      list_price_minor BIGINT NOT NULL CHECK (list_price_minor > 0),
      current_price_minor BIGINT NOT NULL CHECK (current_price_minor > 0),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected','withdrawn','expired')),
      last_actor_role TEXT NOT NULL CHECK (last_actor_role IN ('buyer','seller')),
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_offers_buyer ON marketplace_offers(buyer_user_id,status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_marketplace_offers_seller ON marketplace_offers(seller_user_id,status,created_at DESC);
    CREATE TABLE IF NOT EXISTS marketplace_offer_events (
      id BIGSERIAL PRIMARY KEY,
      offer_id BIGINT NOT NULL REFERENCES marketplace_offers(id) ON DELETE CASCADE,
      actor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_role TEXT NOT NULL CHECK (actor_role IN ('buyer','seller')),
      action TEXT NOT NULL CHECK (action IN ('proposed','countered','accepted','rejected','withdrawn','expired')),
      price_minor BIGINT NOT NULL CHECK (price_minor > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_offer_events_offer ON marketplace_offer_events(offer_id,id);
  `);
}

function createMarketplaceOffersRouter({ pool, authenticateToken, now = () => new Date() } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL pool with connect() is required.");
  if (typeof authenticateToken !== "function") throw new TypeError("Authentication middleware is required.");
  const router = express.Router();
  router.use(authenticateToken);

  router.post("/offers", async (req,res) => {
    const productId=Number(req.body?.productId), price=Number(req.body?.priceMinor), quantity=Number(req.body?.quantity);
    const expiresAt=req.body?.expiresAt ? new Date(req.body.expiresAt) : new Date(now().getTime()+7*86400000);
    if(!Number.isSafeInteger(productId)||productId<1||!Number.isSafeInteger(price)||price<1||
      !Number.isSafeInteger(quantity)||quantity<1||quantity>1000000||
      !Number.isFinite(expiresAt.getTime())||expiresAt<=now()||expiresAt>new Date(now().getTime()+MAX_OFFER_DAYS*86400000)) {
      return res.status(400).json({success:false,code:"OFFER_INPUT_INVALID",error:"Enter a valid product, offer price, quantity and expiry (within 30 days)."});
    }
    try {
      const product=await pool.query(
        "SELECT p.id,p.name,p.price_minor,p.currency,p.stock_quantity,p.seller_user_id,p.active,s.status AS seller_status FROM commerce_products p JOIN commerce_sellers s ON s.user_id=p.seller_user_id WHERE p.id=$1 LIMIT 1",
        [productId]
      );
      const p=product.rows[0];
      if(!p||!p.active||p.seller_status!=="approved"||!p.seller_user_id) return res.status(404).json({success:false,code:"OFFER_PRODUCT_UNAVAILABLE",error:"This product is unavailable for negotiation."});
      if(String(p.seller_user_id)===String(req.user.id)) return res.status(403).json({success:false,code:"OFFER_OWN_PRODUCT",error:"You cannot make an offer on your own product."});
      if(quantity>Number(p.stock_quantity)) return res.status(400).json({success:false,code:"OFFER_STOCK_EXCEEDED",error:"Requested quantity exceeds current available stock."});
      if(price>=Number(p.price_minor)) return res.status(400).json({success:false,code:"OFFER_NOT_BELOW_LIST_PRICE",error:"An offer must be lower than the listed unit price."});
      const client=await pool.connect();
      try {
        await client.query("BEGIN");
        const inserted=await client.query(
          "INSERT INTO marketplace_offers (product_id,buyer_user_id,seller_user_id,currency,list_price_minor,current_price_minor,quantity,last_actor_role,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'buyer',$8) RETURNING id,product_id,buyer_user_id,seller_user_id,currency,list_price_minor,current_price_minor,quantity,status,last_actor_role,expires_at,created_at",
          [productId,req.user.id,p.seller_user_id,p.currency,p.price_minor,price,quantity,expiresAt]
        );
        const offer=inserted.rows[0];
        await client.query("INSERT INTO marketplace_offer_events (offer_id,actor_user_id,actor_role,action,price_minor) VALUES ($1,$2,'buyer','proposed',$3)",[offer.id,req.user.id,price]);
        await client.query("COMMIT");
        return res.status(201).json({success:true,offer});
      } catch(error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    } catch(error) {
      return res.status(500).json({success:false,code:"OFFER_CREATE_FAILED",error:"Could not create the offer."});
    }
  });

  router.get("/offers", async (req,res) => {
    try {
      const result=await pool.query(
        "SELECT o.id,o.product_id,p.name AS product_name,o.buyer_user_id,o.seller_user_id,o.currency,o.list_price_minor,o.current_price_minor,o.quantity,o.status,o.last_actor_role,o.expires_at,o.created_at,o.updated_at,CASE WHEN o.buyer_user_id=$1 THEN 'buyer' ELSE 'seller' END AS my_role FROM marketplace_offers o JOIN commerce_products p ON p.id=o.product_id WHERE o.buyer_user_id=$1 OR o.seller_user_id=$1 ORDER BY o.updated_at DESC LIMIT 100",
        [req.user.id]
      );
      return res.json({success:true,offers:result.rows});
    } catch { return res.status(500).json({success:false,code:"OFFER_LIST_FAILED",error:"Could not load your offers."}); }
  });

  router.get("/offers/:offerId/events", async (req,res) => {
    const id=Number(req.params.offerId);
    if(!Number.isSafeInteger(id)||id<1) return res.status(400).json({success:false,code:"OFFER_ID_INVALID",error:"Invalid offer."});
    try {
      const result=await pool.query(
        "SELECT e.id,e.actor_role,e.action,e.price_minor,e.created_at FROM marketplace_offer_events e JOIN marketplace_offers o ON o.id=e.offer_id WHERE e.offer_id=$1 AND (o.buyer_user_id=$2 OR o.seller_user_id=$2) ORDER BY e.id",
        [id,req.user.id]
      );
      const exists=await pool.query("SELECT id FROM marketplace_offers WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!exists.rows.length) return res.status(404).json({success:false,code:"OFFER_NOT_FOUND",error:"Offer not found."});
      return res.json({success:true,events:result.rows});
    } catch { return res.status(500).json({success:false,code:"OFFER_EVENTS_FAILED",error:"Could not load offer history."}); }
  });

  router.post("/offers/:offerId/respond", async (req,res) => {
    const id=Number(req.params.offerId), action=String(req.body?.action||"").trim().toLowerCase();
    const counterPrice=Number(req.body?.priceMinor);
    if(!Number.isSafeInteger(id)||id<1||!["accept","reject","counter","withdraw"].includes(action)||
      (action==="counter"&&(!Number.isSafeInteger(counterPrice)||counterPrice<1))) {
      return res.status(400).json({success:false,code:"OFFER_ACTION_INVALID",error:"Choose a valid response and provide a positive counter price when needed."});
    }
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const locked=await client.query(
        "SELECT o.*,p.price_minor AS live_list_price,p.stock_quantity,p.active,s.status AS seller_status FROM marketplace_offers o JOIN commerce_products p ON p.id=o.product_id LEFT JOIN commerce_sellers s ON s.user_id=o.seller_user_id WHERE o.id=$1 FOR UPDATE OF o",
        [id]
      );
      const offer=locked.rows[0];
      if(!offer||![String(offer.buyer_user_id),String(offer.seller_user_id)].includes(String(req.user.id))) {
        await client.query("ROLLBACK");
        return res.status(404).json({success:false,code:"OFFER_NOT_FOUND",error:"Offer not found."});
      }
      if(offer.status!=="open") { await client.query("ROLLBACK"); return res.status(409).json({success:false,code:"OFFER_NOT_OPEN",error:"This offer is no longer open."}); }
      if(new Date(offer.expires_at)<=now()) {
        await client.query("UPDATE marketplace_offers SET status='expired',updated_at=CURRENT_TIMESTAMP WHERE id=$1",[id]);
        await client.query("INSERT INTO marketplace_offer_events (offer_id,actor_user_id,actor_role,action,price_minor) VALUES ($1,$2,$3,'expired',$4)",[id,req.user.id,String(offer.buyer_user_id)===String(req.user.id)?"buyer":"seller",offer.current_price_minor]);
        await client.query("COMMIT");
        return res.status(410).json({success:false,code:"OFFER_EXPIRED",error:"This offer has expired."});
      }
      const role=String(offer.buyer_user_id)===String(req.user.id)?"buyer":"seller";
      const isTurn=role!==offer.last_actor_role;
      if(action==="withdraw"&&role==="buyer") {
        await client.query("UPDATE marketplace_offers SET status='withdrawn',updated_at=CURRENT_TIMESTAMP WHERE id=$1",[id]);
      } else {
        if(!isTurn) { await client.query("ROLLBACK"); return res.status(409).json({success:false,code:"OFFER_WAITING_FOR_OTHER_PARTY",error:"Wait for the other party to respond before taking another turn."}); }
        if(role==="seller"&&(offer.active!==true||offer.seller_status!=="approved")) { await client.query("ROLLBACK"); return res.status(409).json({success:false,code:"OFFER_PRODUCT_INACTIVE",error:"The product or seller account is no longer approved and active."}); }
        if(action==="accept"&&(offer.active!==true||offer.seller_status!=="approved")) { await client.query("ROLLBACK"); return res.status(409).json({success:false,code:"OFFER_PRODUCT_INACTIVE",error:"The product or seller account is no longer approved and active."}); }
        if(action==="accept"&&Number(offer.current_price_minor)>Number(offer.live_list_price)) { await client.query("ROLLBACK"); return res.status(409).json({success:false,code:"OFFER_LIST_PRICE_CHANGED",error:"The listing price changed; refresh the negotiation before agreeing."}); }
        if(action==="accept"&&Number(offer.stock_quantity)<Number(offer.quantity)) { await client.query("ROLLBACK"); return res.status(409).json({success:false,code:"OFFER_STOCK_CHANGED",error:"Available stock has changed; this offer cannot be agreed at the requested quantity."}); }
        if(action==="withdraw") { await client.query("ROLLBACK"); return res.status(403).json({success:false,code:"OFFER_WITHDRAW_FORBIDDEN",error:"Only the buyer can withdraw an offer."}); }
        if(action==="counter") {
          if(counterPrice>=Math.min(Number(offer.list_price_minor),Number(offer.live_list_price))) { await client.query("ROLLBACK"); return res.status(400).json({success:false,code:"OFFER_COUNTER_TOO_HIGH",error:"Counter price must remain below the current listing price."}); }
          await client.query("UPDATE marketplace_offers SET current_price_minor=$2,last_actor_role=$3,updated_at=CURRENT_TIMESTAMP WHERE id=$1",[id,counterPrice,role]);
        } else {
          await client.query("UPDATE marketplace_offers SET status=$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1",[id,action==="accept"?"accepted":"rejected"]);
        }
      }
      const eventAction=action==="withdraw"?"withdrawn":action==="accept"?"accepted":action==="reject"?"rejected":"countered";
      const eventPrice=action==="counter"?counterPrice:offer.current_price_minor;
      await client.query("INSERT INTO marketplace_offer_events (offer_id,actor_user_id,actor_role,action,price_minor) VALUES ($1,$2,$3,$4,$5)",[id,req.user.id,role,eventAction,eventPrice]);
      const updated=await client.query("SELECT id,status,current_price_minor,quantity,currency,last_actor_role,expires_at FROM marketplace_offers WHERE id=$1",[id]);
      await client.query("COMMIT");
      return res.json({success:true,offer:updated.rows[0],notice:action==="accept"?"Offer agreed. This does not create an order or collect payment.":undefined});
    } catch(error) {
      try { await client.query("ROLLBACK"); } catch {}
      return res.status(500).json({success:false,code:"OFFER_RESPONSE_FAILED",error:"Could not update this offer."});
    } finally { client.release(); }
  });

  return router;
}

module.exports={ensureMarketplaceOffersSchema,createMarketplaceOffersRouter,MAX_OFFER_DAYS};
