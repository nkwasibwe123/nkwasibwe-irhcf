"use strict";
const express = require("express");
const { getCloudinaryConfigStatus, createDirectUploadSignature, getUploadedAsset, uploadBuffer, getSignedDeliveryUrl, deleteAsset } = require("../media/cloudinary-storage");
const crypto = require("node:crypto");

const MAX_MESSAGE_LENGTH = 4000;
const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
function detectAttachmentMime(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 8 && buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (buffer.length >= 3 && buffer[0]===0xff && buffer[1]===0xd8 && buffer[2]===0xff) return "image/jpeg";
  if (buffer.length >= 12 && buffer.subarray(0,4).toString()==="RIFF" && buffer.subarray(8,12).toString()==="WEBP") return "image/webp";
  if (buffer.length >= 12 && buffer.subarray(0,4).toString()==="RIFF" && buffer.subarray(8,12).toString()==="WAVE") return "audio/wav";
  if (buffer.length >= 12 && buffer.subarray(4,8).toString()==="ftyp") return "video/mp4";
  if (buffer.length >= 5 && buffer.subarray(0,5).toString()==="%PDF-") return "application/pdf";
  if (buffer.length >= 3 && buffer.subarray(0,3).toString()==="ID3") return "audio/mpeg";
  if (buffer.length >= 2 && buffer[0]===0xff && (buffer[1]&0xe0)===0xe0) return "audio/mpeg";
  if (buffer.length >= 4 && buffer.subarray(0,4).toString()==="OggS") return "audio/ogg";
  if (buffer.length >= 12 && buffer.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])) && buffer.subarray(4,64).includes(Buffer.from([0x42,0x82,0x84,0x77,0x65,0x62,0x6d]))) return "audio/webm";
  return null;
}
const isUuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value));
const isPositiveBigIntId = value => /^[1-9][0-9]{0,18}$/.test(String(value)) && BigInt(value) <= 9223372036854775807n;

async function consumeChatRateLimit(db,userId,action,limit) {
  const result=await db.query(`INSERT INTO marketplace_chat_rate_limits(user_id,action,window_started_at,request_count)
    VALUES($1,$2,CURRENT_TIMESTAMP,1)
    ON CONFLICT(user_id,action) DO UPDATE SET
      window_started_at=CASE WHEN marketplace_chat_rate_limits.window_started_at<=CURRENT_TIMESTAMP-INTERVAL '1 minute' THEN CURRENT_TIMESTAMP ELSE marketplace_chat_rate_limits.window_started_at END,
      request_count=CASE WHEN marketplace_chat_rate_limits.window_started_at<=CURRENT_TIMESTAMP-INTERVAL '1 minute' THEN 1 ELSE marketplace_chat_rate_limits.request_count+1 END
    WHERE marketplace_chat_rate_limits.window_started_at<=CURRENT_TIMESTAMP-INTERVAL '1 minute'
       OR marketplace_chat_rate_limits.request_count<$3
    RETURNING request_count`,[userId,action,limit]);
  return result.rows.length>0;
}

async function ensureMarketplaceChatSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS marketplace_conversations (
      id UUID PRIMARY KEY,
      buyer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      seller_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id BIGINT REFERENCES commerce_products(id) ON DELETE SET NULL,
      order_id BIGINT REFERENCES commerce_orders(id) ON DELETE SET NULL,
      last_message_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (buyer_user_id, seller_user_id, product_id, order_id),
      CHECK (buyer_user_id <> seller_user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_conversations_buyer ON marketplace_conversations(buyer_user_id,last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_marketplace_conversations_seller ON marketplace_conversations(seller_user_id,last_message_at DESC);
    CREATE TABLE IF NOT EXISTS marketplace_messages (
      id BIGSERIAL PRIMARY KEY,
      conversation_id UUID NOT NULL REFERENCES marketplace_conversations(id) ON DELETE CASCADE,
      sender_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 4000),
      client_message_id UUID NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      read_at TIMESTAMPTZ,
      edited_at TIMESTAMPTZ,
      deleted_at TIMESTAMPTZ,
      deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reply_to_message_id BIGINT REFERENCES marketplace_messages(id) ON DELETE SET NULL,
      UNIQUE(sender_user_id,client_message_id)
    );
    ALTER TABLE marketplace_messages ADD COLUMN IF NOT EXISTS reply_to_message_id BIGINT REFERENCES marketplace_messages(id) ON DELETE SET NULL;
    ALTER TABLE marketplace_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
    ALTER TABLE marketplace_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
    ALTER TABLE marketplace_messages ADD COLUMN IF NOT EXISTS deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS idx_marketplace_messages_conversation ON marketplace_messages(conversation_id,id DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_marketplace_messages_id_conversation ON marketplace_messages(id,conversation_id);
    CREATE TABLE IF NOT EXISTS marketplace_message_reactions (
      message_id BIGINT NOT NULL,
      conversation_id UUID NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reaction TEXT NOT NULL CHECK (reaction IN ('👍','❤️','😂','😮','😢','🙏')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(message_id,user_id,reaction),
      FOREIGN KEY(message_id,conversation_id) REFERENCES marketplace_messages(id,conversation_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_message_reactions_conversation ON marketplace_message_reactions(conversation_id,message_id);
    CREATE TABLE IF NOT EXISTS marketplace_chat_blocks (
      blocker_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(blocker_user_id,blocked_user_id),
      CHECK(blocker_user_id<>blocked_user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_chat_blocks_blocked ON marketplace_chat_blocks(blocked_user_id,blocker_user_id);
    CREATE TABLE IF NOT EXISTS marketplace_chat_reports (
      id BIGSERIAL PRIMARY KEY,
      conversation_id UUID NOT NULL REFERENCES marketplace_conversations(id) ON DELETE CASCADE,
      message_id BIGINT REFERENCES marketplace_messages(id) ON DELETE SET NULL,
      reporter_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reported_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reason TEXT NOT NULL CHECK(reason IN ('spam','scam','harassment','inappropriate','other')),
      details TEXT NOT NULL DEFAULT '' CHECK(length(details)<=1000),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','under_review','resolved','dismissed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TIMESTAMPTZ,
      admin_note TEXT NOT NULL DEFAULT '' CHECK(length(admin_note)<=2000)
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_chat_reports_status ON marketplace_chat_reports(status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_marketplace_chat_reports_conversation ON marketplace_chat_reports(conversation_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS marketplace_chat_presence (
      conversation_id UUID NOT NULL REFERENCES marketplace_conversations(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      typing_until TIMESTAMPTZ,
      PRIMARY KEY(conversation_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_chat_presence_user ON marketplace_chat_presence(user_id,last_seen_at DESC);
    CREATE TABLE IF NOT EXISTS marketplace_chat_rate_limits (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      action TEXT NOT NULL CHECK(action IN ('message','attachment')),
      window_started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count>=0),
      PRIMARY KEY(user_id,action)
    );
    CREATE TABLE IF NOT EXISTS marketplace_message_attachments (
      id UUID PRIMARY KEY,
      conversation_id UUID NOT NULL,
      message_id BIGINT NOT NULL UNIQUE,
      uploader_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL CHECK(length(file_name) BETWEEN 1 AND 120),
      mime_type TEXT NOT NULL CHECK(mime_type IN ('image/png','image/jpeg','image/webp','application/pdf','audio/mpeg','audio/ogg','audio/webm','audio/wav','video/mp4','video/webm')),
      size_bytes BIGINT NOT NULL CHECK(size_bytes > 0),
      sha256 CHAR(64) NOT NULL,
      content BYTEA,
      cloudinary_public_id TEXT,
      cloudinary_resource_type TEXT,
      cloudinary_format TEXT,
      cloudinary_delivery_type TEXT NOT NULL DEFAULT 'authenticated',
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(message_id,conversation_id) REFERENCES marketplace_messages(id,conversation_id) ON DELETE CASCADE
    );
    ALTER TABLE marketplace_message_attachments DROP CONSTRAINT IF EXISTS marketplace_message_attachments_size_bytes_check;
    ALTER TABLE marketplace_message_attachments ALTER COLUMN size_bytes TYPE BIGINT;
    ALTER TABLE marketplace_message_attachments ADD CONSTRAINT marketplace_message_attachments_size_bytes_check CHECK(size_bytes > 0);
    ALTER TABLE marketplace_message_attachments ALTER COLUMN sha256 DROP NOT NULL;
    ALTER TABLE marketplace_message_attachments ALTER COLUMN content DROP NOT NULL;
    ALTER TABLE marketplace_message_attachments ADD COLUMN IF NOT EXISTS cloudinary_public_id TEXT;
    ALTER TABLE marketplace_message_attachments ADD COLUMN IF NOT EXISTS cloudinary_resource_type TEXT;
    ALTER TABLE marketplace_message_attachments ADD COLUMN IF NOT EXISTS cloudinary_format TEXT;
    ALTER TABLE marketplace_message_attachments ADD COLUMN IF NOT EXISTS cloudinary_delivery_type TEXT NOT NULL DEFAULT 'authenticated';
    CREATE INDEX IF NOT EXISTS idx_marketplace_message_attachments_conversation ON marketplace_message_attachments(conversation_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS marketplace_chat_uploads (
      id UUID PRIMARY KEY,
      conversation_id UUID NOT NULL REFERENCES marketplace_conversations(id) ON DELETE CASCADE,
      uploader_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL CHECK(mime_type IN ('image/png','image/jpeg','image/webp','application/pdf','audio/mpeg','audio/ogg','audio/webm','audio/wav','video/mp4','video/webm')),
      expected_bytes BIGINT NOT NULL CHECK(expected_bytes>0),
      actual_bytes BIGINT,
      resource_type TEXT NOT NULL CHECK(resource_type IN ('image','video','raw')),
      delivery_type TEXT NOT NULL DEFAULT 'authenticated',
      cloudinary_public_id TEXT NOT NULL UNIQUE,
      cloudinary_format TEXT,
      caption TEXT NOT NULL DEFAULT '',
      client_message_id UUID NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed')),
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      message_id BIGINT REFERENCES marketplace_messages(id) ON DELETE SET NULL,
      attachment_id UUID REFERENCES marketplace_message_attachments(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_chat_uploads_owner_status ON marketplace_chat_uploads(uploader_user_id,status,created_at DESC);

    ALTER TABLE marketplace_message_attachments DROP CONSTRAINT IF EXISTS marketplace_message_attachments_mime_type_check;
    ALTER TABLE marketplace_message_attachments ADD CONSTRAINT marketplace_message_attachments_mime_type_check CHECK(mime_type IN ('image/png','image/jpeg','image/webp','application/pdf','audio/mpeg','audio/ogg','audio/webm','audio/wav','video/mp4','video/webm'));
    CREATE TABLE IF NOT EXISTS marketplace_chat_notifications (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id UUID NOT NULL REFERENCES marketplace_conversations(id) ON DELETE CASCADE,
      message_id BIGINT NOT NULL,
      type TEXT NOT NULL DEFAULT 'new_message' CHECK(type='new_message'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      read_at TIMESTAMPTZ,
      UNIQUE(user_id,message_id,type),
      FOREIGN KEY(message_id,conversation_id) REFERENCES marketplace_messages(id,conversation_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_chat_notifications_unread ON marketplace_chat_notifications(user_id,created_at DESC) WHERE read_at IS NULL;
  `);
}

function createMarketplaceChatRouter({ pool, authenticateToken } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("PostgreSQL pool required.");
  if (typeof authenticateToken !== "function") throw new TypeError("Authentication middleware required.");
  const router = express.Router();
  router.use(authenticateToken);

  router.get("/chat/conversations", async (req,res) => {
    try {
      const result = await pool.query(`
        SELECT c.id,c.product_id,c.order_id,c.last_message_at,c.created_at,
          CASE WHEN c.buyer_user_id=$1 THEN c.seller_user_id ELSE c.buyer_user_id END AS other_user_id,
          CASE WHEN c.buyer_user_id=$1 THEN COALESCE(s.shop_name,'Seller') ELSE 'Buyer #' || c.buyer_user_id::text END AS other_name,
          p.name AS product_name,
          EXISTS(SELECT 1 FROM marketplace_chat_blocks b WHERE b.blocker_user_id=$1 AND b.blocked_user_id=CASE WHEN c.buyer_user_id=$1 THEN c.seller_user_id ELSE c.buyer_user_id END) AS is_blocked_by_me,
          EXISTS(SELECT 1 FROM marketplace_chat_blocks b WHERE b.blocker_user_id=CASE WHEN c.buyer_user_id=$1 THEN c.seller_user_id ELSE c.buyer_user_id END AND b.blocked_user_id=$1) AS is_blocked_by_them,
          (SELECT body FROM marketplace_messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_message,
          (SELECT COUNT(*)::int FROM marketplace_messages m WHERE m.conversation_id=c.id AND m.sender_user_id<>$1 AND m.read_at IS NULL) AS unread_count
        FROM marketplace_conversations c
        LEFT JOIN commerce_sellers s ON s.user_id=CASE WHEN c.buyer_user_id=$1 THEN c.seller_user_id ELSE NULL END
        LEFT JOIN commerce_products p ON p.id=c.product_id
        WHERE c.buyer_user_id=$1 OR c.seller_user_id=$1
        ORDER BY c.last_message_at DESC NULLS LAST,c.created_at DESC LIMIT 100
      `,[req.user.id]);
      return res.json({success:true,conversations:result.rows});
    } catch { return res.status(500).json({success:false,code:"CHAT_LIST_FAILED",error:"Could not load conversations."}); }
  });

  router.post("/chat/conversations", async (req,res) => {
    const productId = req.body?.productId == null ? null : Number(req.body.productId);
    const orderId = req.body?.orderId == null ? null : Number(req.body.orderId);
    const sellerUserId = req.body?.sellerUserId == null ? null : Number(req.body.sellerUserId);
    if ((productId !== null && (!Number.isSafeInteger(productId)||productId<1)) ||
        (orderId !== null && (!Number.isSafeInteger(orderId)||orderId<1)) ||
        (sellerUserId !== null && (!Number.isSafeInteger(sellerUserId)||sellerUserId<1)) ||
        (productId === null && orderId === null && sellerUserId === null) ||
        (productId !== null && orderId !== null)) {
      return res.status(400).json({success:false,code:"CHAT_CONTEXT_INVALID",error:"Choose one valid product, order or seller to start a conversation."});
    }
    let client;
    try {
      client = await pool.connect();
      let buyerId, sellerId;
      if (orderId !== null) {
        const order = await client.query(
          "SELECT o.user_id AS buyer_user_id,oi.seller_user_id FROM commerce_orders o JOIN commerce_order_items oi ON oi.order_id=o.id WHERE o.id=$1 AND oi.seller_user_id IS NOT NULL AND ($3::integer IS NULL OR oi.seller_user_id=$3) AND (o.user_id=$2 OR oi.seller_user_id=$2) ORDER BY (oi.seller_user_id=$2) DESC,oi.id LIMIT 1",
          [orderId,req.user.id,sellerUserId]
        );
        if (!order.rows[0]) return res.status(404).json({success:false,code:"CHAT_ORDER_NOT_FOUND",error:"No eligible seller conversation exists for this order."});
        buyerId=Number(order.rows[0].buyer_user_id);
        sellerId=Number(order.rows[0].seller_user_id);
        if (Number(req.user.id)!==buyerId && Number(req.user.id)!==sellerId) return res.status(403).json({success:false,code:"CHAT_FORBIDDEN",error:"You are not a participant in this order."});
      } else if (productId !== null) {
        const product=await client.query("SELECT p.seller_user_id,s.status FROM commerce_products p JOIN commerce_sellers s ON s.user_id=p.seller_user_id WHERE p.id=$1 AND p.active=TRUE LIMIT 1",[productId]);
        if(!product.rows[0]||product.rows[0].status!=="approved")return res.status(404).json({success:false,code:"CHAT_PRODUCT_NOT_FOUND",error:"This product is unavailable for messaging."});
        buyerId=Number(req.user.id);
        sellerId=Number(product.rows[0].seller_user_id);
      } else {
        const seller=await client.query("SELECT user_id FROM commerce_sellers WHERE user_id=$1 AND status='approved'",[sellerUserId]);
        if(!seller.rows[0])return res.status(404).json({success:false,code:"CHAT_SELLER_NOT_FOUND",error:"Approved seller not found."});
        buyerId=Number(req.user.id);
        sellerId=sellerUserId;
      }
      if(buyerId===sellerId)return res.status(400).json({success:false,code:"CHAT_SELF_MESSAGE",error:"You cannot start a conversation with yourself."});
      const blocked=await client.query("SELECT 1 FROM marketplace_chat_blocks WHERE (blocker_user_id=$1 AND blocked_user_id=$2) OR (blocker_user_id=$2 AND blocked_user_id=$1) LIMIT 1",[buyerId,sellerId]);
      if(blocked.rows.length)return res.status(403).json({success:false,code:"CHAT_BLOCKED",error:"Messaging is unavailable between these accounts."});
      await client.query("BEGIN");
      const lockKey=[buyerId,sellerId,productId??"none",orderId??"none"].join(":");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[lockKey]);
      const existing=await client.query(
        "SELECT id FROM marketplace_conversations WHERE buyer_user_id=$1 AND seller_user_id=$2 AND product_id IS NOT DISTINCT FROM $3::bigint AND order_id IS NOT DISTINCT FROM $4::bigint LIMIT 1",
        [buyerId,sellerId,productId,orderId]
      );
      let conversationId=existing.rows[0]?.id;
      if(!conversationId){
        const id=crypto.randomUUID();
        const inserted=await client.query(
          "INSERT INTO marketplace_conversations(id,buyer_user_id,seller_user_id,product_id,order_id) VALUES($1,$2,$3,$4,$5) RETURNING id",
          [id,buyerId,sellerId,productId,orderId]
        );
        conversationId=inserted.rows[0].id;
      }
      await client.query("COMMIT");
      return res.status(existing.rows.length?200:201).json({success:true,conversationId});
    } catch (error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      console.error("[MARKET_CHAT] Conversation creation failed:",error);
      return res.status(500).json({success:false,code:"CHAT_CREATE_FAILED",error:"Could not start this conversation."});
    } finally {
      if (client) client.release();
    }
  });

  router.get("/chat/conversations/:id/messages", async(req,res)=>{
    const id=String(req.params.id||"");
    if(!isUuid(id))return res.status(400).json({success:false,code:"CHAT_ID_INVALID",error:"Invalid conversation."});
    try{
      const member=await pool.query("SELECT id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!member.rows.length)return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});
      const before=req.query.before==null?null:String(req.query.before);
      if(before!==null&&!isPositiveBigIntId(before))return res.status(400).json({success:false,code:"CHAT_CURSOR_INVALID",error:"Invalid message cursor."});
      if(req.query.before!=null&&before===null)return res.status(400).json({success:false,code:"CHAT_CURSOR_INVALID",error:"Invalid message cursor."});
      await pool.query("UPDATE marketplace_messages SET read_at=CURRENT_TIMESTAMP WHERE conversation_id=$1 AND sender_user_id<>$2 AND read_at IS NULL",[id,req.user.id]);
      const rows=await pool.query(`SELECT m.id,m.sender_user_id,(m.sender_user_id=$3) AS is_mine,CASE WHEN m.deleted_at IS NOT NULL THEN 'This message was deleted' ELSE m.body END AS body,m.client_message_id,m.created_at,m.read_at,m.edited_at,m.deleted_at,m.reply_to_message_id,CASE WHEN parent.deleted_at IS NOT NULL THEN 'Message deleted' ELSE parent.body END AS reply_to_body,parent.sender_user_id AS reply_to_sender_user_id,
        COALESCE((SELECT json_agg(json_build_object('id',a.id,'file_name',a.file_name,'mime_type',a.mime_type,'size_bytes',a.size_bytes) ORDER BY a.created_at) FROM marketplace_message_attachments a WHERE a.message_id=m.id AND m.deleted_at IS NULL),'[]'::json) AS attachments,
        CASE WHEN m.deleted_at IS NULL THEN COALESCE((SELECT json_agg(json_build_object('reaction',r.reaction,'count',r.reaction_count,'reacted_by_me',r.reacted_by_me)) FROM (
          SELECT reaction,COUNT(*)::int AS reaction_count,BOOL_OR(user_id=$3) AS reacted_by_me
          FROM marketplace_message_reactions WHERE message_id=m.id GROUP BY reaction
        ) r),'[]'::json) ELSE '[]'::json END AS reactions
        FROM marketplace_messages m LEFT JOIN marketplace_messages parent ON parent.id=m.reply_to_message_id WHERE m.conversation_id=$1 AND ($2::bigint IS NULL OR m.id<$2) ORDER BY m.id DESC LIMIT 101`,[id,before,req.user.id]);
      const hasMore=rows.rows.length>100;
      const messages=rows.rows.slice(0,100).reverse();
      return res.json({success:true,messages,hasMore,nextBefore:hasMore?messages[0]?.id:null});
    }catch{return res.status(500).json({success:false,code:"CHAT_MESSAGES_FAILED",error:"Could not load messages."});}
  });

  const allowedReactions=new Set(["👍","❤️","😂","😮","😢","🙏"]);
  router.post("/chat/conversations/:id/messages/:messageId/reactions",async(req,res)=>{
    const id=String(req.params.id||""),messageId=String(req.params.messageId||""),reaction=String(req.body?.reaction||"");
    if(!isUuid(id)||!isPositiveBigIntId(messageId)||!allowedReactions.has(reaction))
      return res.status(400).json({success:false,code:"CHAT_REACTION_INVALID",error:"Choose a valid message and supported reaction."});
    try{
      const result=await pool.query(`INSERT INTO marketplace_message_reactions(message_id,conversation_id,user_id,reaction)
        SELECT m.id,m.conversation_id,$3,$4 FROM marketplace_messages m
        JOIN marketplace_conversations c ON c.id=m.conversation_id
        WHERE m.id=$1 AND m.conversation_id=$2 AND (c.buyer_user_id=$3 OR c.seller_user_id=$3)
        ON CONFLICT(message_id,user_id,reaction) DO NOTHING RETURNING message_id,reaction`,[messageId,id,req.user.id,reaction]);
      const exists=await pool.query("SELECT 1 FROM marketplace_messages m JOIN marketplace_conversations c ON c.id=m.conversation_id WHERE m.id=$1 AND m.conversation_id=$2 AND (c.buyer_user_id=$3 OR c.seller_user_id=$3)",[messageId,id,req.user.id]);
      if(!exists.rows.length)return res.status(404).json({success:false,code:"CHAT_MESSAGE_NOT_FOUND",error:"Message not found."});
      return res.status(200).json({success:true,added:result.rows.length>0});
    }catch{return res.status(500).json({success:false,code:"CHAT_REACTION_FAILED",error:"Could not add reaction."});}
  });
  router.delete("/chat/conversations/:id/messages/:messageId/reactions/:reaction",async(req,res)=>{
    const id=String(req.params.id||""),messageId=String(req.params.messageId||""),reaction=String(req.params.reaction||"");
    if(!isUuid(id)||!isPositiveBigIntId(messageId)||!allowedReactions.has(reaction))
      return res.status(400).json({success:false,code:"CHAT_REACTION_INVALID",error:"Choose a valid message and supported reaction."});
    try{
      const result=await pool.query(`DELETE FROM marketplace_message_reactions r USING marketplace_messages m,marketplace_conversations c
        WHERE r.message_id=m.id AND r.conversation_id=c.id AND r.conversation_id=$1 AND r.message_id=$2
          AND r.user_id=$3 AND r.reaction=$4 AND c.id=$1 AND (c.buyer_user_id=$3 OR c.seller_user_id=$3)
        RETURNING r.message_id`,[id,messageId,req.user.id,reaction]);
      return res.json({success:true,removed:result.rows.length>0});
    }catch{return res.status(500).json({success:false,code:"CHAT_REACTION_FAILED",error:"Could not remove reaction."});}
  });

  router.post("/chat/conversations/:id/block",async(req,res)=>{
    const id=String(req.params.id||"");
    if(!isUuid(id))return res.status(400).json({success:false,code:"CHAT_ID_INVALID",error:"Invalid conversation."});
    try{
      const peer=await pool.query("SELECT CASE WHEN buyer_user_id=$2 THEN seller_user_id ELSE buyer_user_id END AS peer_id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!peer.rows.length)return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});
      const peerId=Number(peer.rows[0].peer_id);
      if(peerId===Number(req.user.id))return res.status(400).json({success:false,code:"CHAT_SELF_BLOCK",error:"You cannot block your own account."});
      const result=await pool.query("INSERT INTO marketplace_chat_blocks(blocker_user_id,blocked_user_id) VALUES($1,$2) ON CONFLICT(blocker_user_id,blocked_user_id) DO NOTHING RETURNING blocker_user_id",[req.user.id,peerId]);
      return res.json({success:true,blocked:true,changed:result.rows.length>0});
    }catch{return res.status(500).json({success:false,code:"CHAT_BLOCK_FAILED",error:"Could not block this account."});}
  });
  router.delete("/chat/conversations/:id/block",async(req,res)=>{
    const id=String(req.params.id||"");
    if(!isUuid(id))return res.status(400).json({success:false,code:"CHAT_ID_INVALID",error:"Invalid conversation."});
    try{
      const peer=await pool.query("SELECT CASE WHEN buyer_user_id=$2 THEN seller_user_id ELSE buyer_user_id END AS peer_id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!peer.rows.length)return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});
      const result=await pool.query("DELETE FROM marketplace_chat_blocks WHERE blocker_user_id=$1 AND blocked_user_id=$2 RETURNING blocker_user_id",[req.user.id,peer.rows[0].peer_id]);
      return res.json({success:true,blocked:false,changed:result.rows.length>0});
    }catch{return res.status(500).json({success:false,code:"CHAT_UNBLOCK_FAILED",error:"Could not unblock this account."});}
  });
  router.post("/chat/conversations/:id/reports",async(req,res)=>{
    const id=String(req.params.id||""),messageId=req.body?.messageId==null?null:String(req.body.messageId);
    const reason=String(req.body?.reason||""),details=typeof req.body?.details==="string"?req.body.details.trim():"";
    if(!isUuid(id)||!["spam","scam","harassment","inappropriate","other"].includes(reason)||details.length>1000||(messageId!==null&&!isPositiveBigIntId(messageId)))
      return res.status(400).json({success:false,code:"CHAT_REPORT_INVALID",error:"Choose a valid report reason and optional message."});
    try{
      const member=await pool.query("SELECT CASE WHEN buyer_user_id=$2 THEN seller_user_id ELSE buyer_user_id END AS peer_id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!member.rows.length)return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});
      if(messageId!==null){const message=await pool.query("SELECT id FROM marketplace_messages WHERE id=$1 AND conversation_id=$2",[messageId,id]);if(!message.rows.length)return res.status(404).json({success:false,code:"CHAT_MESSAGE_NOT_FOUND",error:"Message not found in this conversation."});}
      const result=await pool.query("INSERT INTO marketplace_chat_reports(conversation_id,message_id,reporter_user_id,reported_user_id,reason,details) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,status,created_at",[id,messageId,req.user.id,member.rows[0].peer_id,reason,details]);
      return res.status(201).json({success:true,report:result.rows[0]});
    }catch{return res.status(500).json({success:false,code:"CHAT_REPORT_FAILED",error:"Could not submit this report."});}
  });

  const isChatAdmin = req => String(process.env.COMMERCE_ADMIN_USER_IDS||"").split(",").map(value=>value.trim()).filter(Boolean).includes(String(req.user.id));
  router.get("/chat/admin/reports",async(req,res)=>{
    if(!isChatAdmin(req))return res.status(403).json({success:false,code:"CHAT_ADMIN_REQUIRED",error:"Marketplace moderation access is restricted to configured administrators."});
    const status=req.query.status==null?"pending":String(req.query.status);
    if(!["pending","under_review","resolved","dismissed","all"].includes(status))return res.status(400).json({success:false,code:"CHAT_REPORT_FILTER_INVALID",error:"Invalid report status filter."});
    const limit=Math.max(1,Math.min(100,Number.parseInt(req.query.limit,10)||50));
    try{
      const result=await pool.query(`SELECT r.id,r.conversation_id,r.message_id,r.reporter_user_id,r.reported_user_id,r.reason,r.details,r.status,r.created_at,r.reviewed_by,r.reviewed_at,r.admin_note,m.body AS reported_message
        FROM marketplace_chat_reports r LEFT JOIN marketplace_messages m ON m.id=r.message_id
        WHERE ($1='all' OR r.status=$1) ORDER BY r.created_at DESC,r.id DESC LIMIT $2`,[status,limit]);
      return res.json({success:true,reports:result.rows});
    }catch{return res.status(500).json({success:false,code:"CHAT_REPORTS_LOAD_FAILED",error:"Could not load moderation reports."});}
  });
  router.patch("/chat/admin/reports/:id",async(req,res)=>{
    if(!isChatAdmin(req))return res.status(403).json({success:false,code:"CHAT_ADMIN_REQUIRED",error:"Marketplace moderation access is restricted to configured administrators."});
    const reportId=String(req.params.id||""),status=String(req.body?.status||""),adminNote=typeof req.body?.adminNote==="string"?req.body.adminNote.trim():"";
    if(!isPositiveBigIntId(reportId)||!["under_review","resolved","dismissed"].includes(status)||adminNote.length>2000)
      return res.status(400).json({success:false,code:"CHAT_REPORT_UPDATE_INVALID",error:"Choose a valid report status and a note under 2000 characters."});
    try{
      const result=await pool.query(`UPDATE marketplace_chat_reports SET status=$2,admin_note=$3,reviewed_by=$4,reviewed_at=CURRENT_TIMESTAMP
        WHERE id=$1 RETURNING id,status,admin_note,reviewed_by,reviewed_at`,[reportId,status,adminNote,req.user.id]);
      if(!result.rows.length)return res.status(404).json({success:false,code:"CHAT_REPORT_NOT_FOUND",error:"Moderation report not found."});
      return res.json({success:true,report:result.rows[0]});
    }catch{return res.status(500).json({success:false,code:"CHAT_REPORT_UPDATE_FAILED",error:"Could not update moderation report."});}
  });

  router.post("/chat/conversations/:id/messages", async(req,res)=>{
    const id=String(req.params.id||"");
    const body=typeof req.body?.body==="string"?req.body.body.trim():"";
    const clientMessageId=String(req.body?.clientMessageId||"");
    const rawReplyId=req.body?.replyToMessageId;
    const replyToMessageId=rawReplyId==null||rawReplyId===""?null:String(rawReplyId);
    if(!isUuid(id)||!body||body.length>MAX_MESSAGE_LENGTH||!isUuid(clientMessageId)||(replyToMessageId!==null&&!isPositiveBigIntId(replyToMessageId)))
      return res.status(400).json({success:false,code:"CHAT_MESSAGE_INVALID",error:"Message must contain 1–4000 characters and a valid client message ID."});
    try{
      const member=await pool.query("SELECT id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!member.rows.length)return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});
      const blocked=await pool.query("SELECT 1 FROM marketplace_chat_blocks b JOIN marketplace_conversations c ON c.id=$1 WHERE (b.blocker_user_id=c.buyer_user_id AND b.blocked_user_id=c.seller_user_id) OR (b.blocker_user_id=c.seller_user_id AND b.blocked_user_id=c.buyer_user_id) LIMIT 1",[id]);
      if(blocked.rows.length)return res.status(403).json({success:false,code:"CHAT_BLOCKED",error:"Messaging is unavailable between these accounts."});
      if(replyToMessageId!==null){const parent=await pool.query("SELECT id FROM marketplace_messages WHERE id=$1 AND conversation_id=$2",[replyToMessageId,id]);if(!parent.rows.length)return res.status(404).json({success:false,code:"CHAT_REPLY_NOT_FOUND",error:"The message you are replying to was not found in this conversation."});}
      if(!await consumeChatRateLimit(pool,req.user.id,"message",20))return res.status(429).set("Retry-After","60").json({success:false,code:"CHAT_RATE_LIMITED",error:"You are sending messages too quickly. Try again in about a minute."});
      const result=await pool.query(`INSERT INTO marketplace_messages(conversation_id,sender_user_id,body,client_message_id,reply_to_message_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(sender_user_id,client_message_id) DO UPDATE SET body=marketplace_messages.body WHERE marketplace_messages.conversation_id=EXCLUDED.conversation_id RETURNING id,sender_user_id,body,client_message_id,created_at,read_at,reply_to_message_id`,[id,req.user.id,body,clientMessageId,replyToMessageId]);
      if(!result.rows[0])return res.status(409).json({success:false,code:"CHAT_MESSAGE_ID_REUSED",error:"This message identifier was already used in another conversation. Retry with a new message."});
      await pool.query("UPDATE marketplace_conversations SET last_message_at=GREATEST(COALESCE(last_message_at,'epoch'::timestamptz),$2::timestamptz) WHERE id=$1",[id,result.rows[0].created_at]);
      try{await pool.query("INSERT INTO marketplace_chat_notifications(user_id,conversation_id,message_id,type) SELECT CASE WHEN c.buyer_user_id=$2 THEN c.seller_user_id ELSE c.buyer_user_id END,c.id,$3,'new_message' FROM marketplace_conversations c WHERE c.id=$1 ON CONFLICT(user_id,message_id,type) DO NOTHING",[id,req.user.id,result.rows[0].id]);}catch(error){console.warn("[MARKET_CHAT] Notification insert failed:",error.message);}
      return res.status(201).json({success:true,message:result.rows[0]});
    }catch{return res.status(500).json({success:false,code:"CHAT_SEND_FAILED",error:"Could not send this message."});}
  });
  router.post("/chat/conversations/:id/presence",async(req,res)=>{
    const id=String(req.params.id||"");
    if(!isUuid(id)||typeof req.body?.typing!=="boolean")
      return res.status(400).json({success:false,code:"CHAT_PRESENCE_INVALID",error:"Invalid conversation presence update."});
    try{
      const member=await pool.query("SELECT id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!member.rows.length)return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});
      const blocked=await pool.query("SELECT 1 FROM marketplace_chat_blocks b JOIN marketplace_conversations c ON c.id=$1 WHERE (b.blocker_user_id=c.buyer_user_id AND b.blocked_user_id=c.seller_user_id) OR (b.blocker_user_id=c.seller_user_id AND b.blocked_user_id=c.buyer_user_id) LIMIT 1",[id]);
      if(blocked.rows.length)return res.status(403).json({success:false,code:"CHAT_BLOCKED",error:"Presence is unavailable for this conversation."});
      const result=await pool.query(`INSERT INTO marketplace_chat_presence(conversation_id,user_id,last_seen_at,typing_until)
        VALUES($1,$2,CURRENT_TIMESTAMP,CASE WHEN $3 THEN CURRENT_TIMESTAMP+INTERVAL '8 seconds' ELSE NULL END)
        ON CONFLICT(conversation_id,user_id) DO UPDATE SET last_seen_at=CURRENT_TIMESTAMP,
          typing_until=CASE WHEN $3 THEN CURRENT_TIMESTAMP+INTERVAL '8 seconds' ELSE NULL END
        RETURNING last_seen_at`,[id,req.user.id,req.body.typing]);
      return res.json({success:true,lastSeenAt:result.rows[0].last_seen_at});
    }catch{return res.status(500).json({success:false,code:"CHAT_PRESENCE_UPDATE_FAILED",error:"Could not update presence."});}
  });

  router.get("/chat/conversations/:id/presence",async(req,res)=>{
    const id=String(req.params.id||"");
    if(!isUuid(id))return res.status(400).json({success:false,code:"CHAT_ID_INVALID",error:"Invalid conversation."});
    try{
      const member=await pool.query("SELECT CASE WHEN buyer_user_id=$2 THEN seller_user_id ELSE buyer_user_id END AS peer_id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!member.rows.length)return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});
      const blocked=await pool.query("SELECT 1 FROM marketplace_chat_blocks b JOIN marketplace_conversations c ON c.id=$1 WHERE (b.blocker_user_id=c.buyer_user_id AND b.blocked_user_id=c.seller_user_id) OR (b.blocker_user_id=c.seller_user_id AND b.blocked_user_id=c.buyer_user_id) LIMIT 1",[id]);
      if(blocked.rows.length)return res.status(403).json({success:false,code:"CHAT_BLOCKED",error:"Presence is unavailable for this conversation."});
      const result=await pool.query(`SELECT last_seen_at,
        (last_seen_at>CURRENT_TIMESTAMP-INTERVAL '45 seconds') AS online,
        (typing_until>CURRENT_TIMESTAMP) AS typing
        FROM marketplace_chat_presence WHERE conversation_id=$1 AND user_id=$2`,[id,member.rows[0].peer_id]);
      const row=result.rows[0];
      return res.json({success:true,presence:{online:Boolean(row?.online),typing:Boolean(row?.typing),lastSeenAt:row?.last_seen_at||null}});
    }catch{return res.status(500).json({success:false,code:"CHAT_PRESENCE_LOAD_FAILED",error:"Could not load presence."});}
  });

  const directAttachmentMaxBytes=Math.max(1024*1024,Math.min(2*1024*1024*1024,Number(process.env.MARKET_CHAT_MAX_ATTACHMENT_BYTES)||100*1024*1024));
  const directAttachmentTypes=new Set(["image/png","image/jpeg","image/webp","application/pdf","audio/mpeg","audio/ogg","audio/webm","audio/wav","video/mp4","video/webm"]);
  router.post("/chat/conversations/:id/attachments/sign",async(req,res)=>{
    const id=String(req.params.id||"");
    const fileName=String(req.body?.fileName||"").replace(/[\\\\/]/g,"_").replace(/[\\u0000-\\u001f\\u007f]/g,"").replace(/^\\.+/,"").trim().slice(0,120);
    const mimeType=String(req.body?.mimeType||"").toLowerCase().trim();
    const sizeBytes=Number(req.body?.sizeBytes);
    const caption=String(req.body?.caption||"").trim().slice(0,500);
    const clientMessageId=isUuid(req.body?.clientMessageId)?String(req.body.clientMessageId):crypto.randomUUID();
    if(!isUuid(id)||!fileName||!directAttachmentTypes.has(mimeType)||!Number.isSafeInteger(sizeBytes)||sizeBytes<1||sizeBytes>directAttachmentMaxBytes)
      return res.status(400).json({success:false,code:"CHAT_ATTACHMENT_INVALID",error:"Choose a supported non-empty file within the configured upload limit."});
    if(!getCloudinaryConfigStatus().configured)return res.status(503).json({success:false,code:"CHAT_STORAGE_UNAVAILABLE",error:"Cloudinary storage is not configured."});
    try{
      const member=await pool.query("SELECT id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!member.rows.length)return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});
      const blocked=await pool.query("SELECT 1 FROM marketplace_chat_blocks b JOIN marketplace_conversations c ON c.id=$1 WHERE (b.blocker_user_id=c.buyer_user_id AND b.blocked_user_id=c.seller_user_id) OR (b.blocker_user_id=c.seller_user_id AND b.blocked_user_id=c.buyer_user_id) LIMIT 1",[id]);
      if(blocked.rows.length)return res.status(403).json({success:false,code:"CHAT_BLOCKED",error:"Messaging is unavailable between these accounts."});
      if(!await consumeChatRateLimit(pool,req.user.id,"attachment",6))return res.status(429).set("Retry-After","60").json({success:false,code:"CHAT_RATE_LIMITED",error:"You are uploading files too quickly. Try again in about a minute."});
      const resourceType=mimeType.startsWith("image/")?"image":(mimeType.startsWith("audio/")||mimeType.startsWith("video/"))?"video":"raw";
      const uploadId=crypto.randomUUID(),publicId=uploadId,folder="nkwasibwe-irhcf/marketplace";
      const expiresAt=new Date(Date.now()+60*60*1000);
      const signed=createDirectUploadSignature({publicId,folder,resourceType,deliveryType:"authenticated"});
      await pool.query("INSERT INTO marketplace_chat_uploads(id,conversation_id,uploader_user_id,file_name,mime_type,expected_bytes,resource_type,delivery_type,cloudinary_public_id,caption,client_message_id,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,'authenticated',$8,$9,$10,$11)",[uploadId,id,req.user.id,fileName,mimeType,sizeBytes,resourceType,publicId,caption,clientMessageId,expiresAt]);
      return res.status(201).json({success:true,upload:{id:uploadId,signature:signed.signature,timestamp:signed.timestamp,apiKey:signed.apiKey,cloudName:signed.cloudName,uploadUrl:signed.uploadUrl,folder:signed.folder,publicId:signed.publicId,resourceType,deliveryType:signed.deliveryType,overwrite:false,clientMessageId,expiresAt:expiresAt.toISOString(),chunkSize:6*1024*1024,chunked:sizeBytes>20*1024*1024}});
    }catch(error){return res.status(500).json({success:false,code:"CHAT_ATTACHMENT_SIGN_FAILED",error:"Could not prepare this attachment upload."});}
  });

  router.post("/chat/conversations/:id/attachments/:uploadId/confirm",async(req,res)=>{
    const id=String(req.params.id||""),uploadId=String(req.params.uploadId||"");
    if(!isUuid(id)||!isUuid(uploadId))return res.status(400).json({success:false,code:"CHAT_ATTACHMENT_INVALID",error:"Invalid upload reference."});
    let client=null,storedAsset=null;
    try{
      const lookup=await pool.query("SELECT * FROM marketplace_chat_uploads WHERE id=$1 AND conversation_id=$2 AND uploader_user_id=$3",[uploadId,id,req.user.id]);
      if(!lookup.rows.length)return res.status(404).json({success:false,code:"CHAT_UPLOAD_NOT_FOUND",error:"Upload not found."});
      const row=lookup.rows[0];
      if(row.status==="confirmed"){
        const attachment=await pool.query("SELECT id,file_name,mime_type,size_bytes FROM marketplace_message_attachments WHERE id=$1 AND conversation_id=$2",[row.attachment_id,id]);
        if(attachment.rows[0])return res.json({success:true,messageId:row.message_id,attachment:attachment.rows[0]});
        return res.status(409).json({success:false,code:"CHAT_UPLOAD_FINALIZING",error:"Attachment confirmation is still being finalized."});
      }
      if(new Date(row.expires_at).getTime()<Date.now())return res.status(410).json({success:false,code:"CHAT_UPLOAD_EXPIRED",error:"Upload ticket expired. Start again."});
      const asset=await getUploadedAsset(row.cloudinary_public_id,row.resource_type,row.delivery_type);
      const actualBytes=Number(asset.bytes||0);
      if(asset.public_id!==row.cloudinary_public_id||asset.resource_type!==row.resource_type||asset.type!==row.delivery_type||!Number.isSafeInteger(actualBytes)||actualBytes<1||actualBytes!==Number(row.expected_bytes)||actualBytes>directAttachmentMaxBytes)
        return res.status(422).json({success:false,code:"CHAT_UPLOAD_MISMATCH",error:"Uploaded file did not match the approved file details."});
      client=await pool.connect();await client.query("BEGIN");
      const member=await client.query("SELECT id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!member.rows.length){await client.query("ROLLBACK");return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});}
      const blocked=await client.query("SELECT 1 FROM marketplace_chat_blocks b JOIN marketplace_conversations c ON c.id=$1 WHERE (b.blocker_user_id=c.buyer_user_id AND b.blocked_user_id=c.seller_user_id) OR (b.blocker_user_id=c.seller_user_id AND b.blocked_user_id=c.buyer_user_id) LIMIT 1",[id]);
      if(blocked.rows.length){await client.query("ROLLBACK");return res.status(403).json({success:false,code:"CHAT_BLOCKED",error:"Messaging is unavailable between these accounts."});}
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)",[req.user.id]);
      const lockedUpload=await client.query("SELECT status,attachment_id,message_id FROM marketplace_chat_uploads WHERE id=$1 AND uploader_user_id=$2 FOR UPDATE",[uploadId,req.user.id]);
      if(!lockedUpload.rows.length){await client.query("ROLLBACK");return res.status(404).json({success:false,code:"CHAT_UPLOAD_NOT_FOUND",error:"Upload not found."});}
      if(lockedUpload.rows[0].status==="confirmed"){
        const existingAttachment=await client.query("SELECT id,file_name,mime_type,size_bytes FROM marketplace_message_attachments WHERE id=$1 AND conversation_id=$2",[lockedUpload.rows[0].attachment_id,id]);
        await client.query("COMMIT");
        if(existingAttachment.rows[0])return res.json({success:true,messageId:lockedUpload.rows[0].message_id,attachment:existingAttachment.rows[0]});
        return res.status(409).json({success:false,code:"CHAT_UPLOAD_FINALIZING",error:"Attachment confirmation is still being finalized."});
      }
      const usage=await client.query("SELECT COUNT(*)::int AS file_count,COALESCE(SUM(size_bytes),0)::bigint AS total_bytes FROM marketplace_message_attachments WHERE uploader_user_id=$1 AND created_at>=date_trunc('day',CURRENT_TIMESTAMP)",[req.user.id]);
      if(Number(usage.rows[0]?.file_count||0)>=20||Number(usage.rows[0]?.total_bytes||0)+actualBytes>50*1024*1024){await client.query("ROLLBACK");return res.status(429).set("Retry-After","3600").json({success:false,code:"CHAT_ATTACHMENT_DAILY_LIMIT",error:"Daily attachment allowance reached (20 files or 50 MB). Try again tomorrow."});}
      const body=row.caption||("Shared a file: "+row.file_name);
      const message=(await client.query("INSERT INTO marketplace_messages(conversation_id,sender_user_id,body,client_message_id) VALUES($1,$2,$3,$4) ON CONFLICT(sender_user_id,client_message_id) DO NOTHING RETURNING id,sender_user_id,body,client_message_id,created_at,read_at",[id,req.user.id,body,row.client_message_id])).rows[0];
      if(!message){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"CHAT_MESSAGE_ID_REUSED",error:"This message identifier was already used."});}
      const attachment=(await client.query("INSERT INTO marketplace_message_attachments(id,conversation_id,message_id,uploader_user_id,file_name,mime_type,size_bytes,sha256,content,cloudinary_public_id,cloudinary_resource_type,cloudinary_format,cloudinary_delivery_type) VALUES($1,$2,$3,$4,$5,$6,$7,NULL,NULL,$8,$9,$10,$11) RETURNING id,file_name,mime_type,size_bytes",[crypto.randomUUID(),id,message.id,req.user.id,row.file_name,row.mime_type,actualBytes,row.cloudinary_public_id,row.resource_type,String(asset.format||"").slice(0,12),row.delivery_type])).rows[0];
      await client.query("UPDATE marketplace_conversations SET last_message_at=GREATEST(COALESCE(last_message_at,'epoch'::timestamptz),$2::timestamptz) WHERE id=$1",[id,message.created_at]);
      await client.query("INSERT INTO marketplace_chat_notifications(user_id,conversation_id,message_id,type) SELECT CASE WHEN c.buyer_user_id=$2 THEN c.seller_user_id ELSE c.buyer_user_id END,c.id,$3,'new_message' FROM marketplace_conversations c WHERE c.id=$1 ON CONFLICT(user_id,message_id,type) DO NOTHING",[id,req.user.id,message.id]);
      await client.query("UPDATE marketplace_chat_uploads SET status='confirmed',actual_bytes=$2,cloudinary_format=$3,message_id=$4,attachment_id=$5 WHERE id=$1 AND status='pending'",[uploadId,actualBytes,String(asset.format||"").slice(0,12),message.id,attachment.id]);
      await client.query("COMMIT");
      return res.status(201).json({success:true,message,attachment});
    }catch(error){
      if(client){try{await client.query("ROLLBACK");}catch{}}
      try{
        const pendingAsset=(await pool.query("SELECT cloudinary_public_id,resource_type,delivery_type FROM marketplace_chat_uploads WHERE id=$1 AND uploader_user_id=$2",[uploadId,req.user.id])).rows[0];
        if(pendingAsset)await deleteAsset(pendingAsset.cloudinary_public_id,pendingAsset.resource_type,pendingAsset.delivery_type);
      }catch{}
      return res.status(500).json({success:false,code:"CHAT_ATTACHMENT_CONFIRM_FAILED",error:"Could not finish uploading this attachment."});
    }finally{if(client)client.release();}
  });

  router.post("/chat/conversations/:id/attachments/:uploadId/cancel",async(req,res)=>{
    const id=String(req.params.id||""),uploadId=String(req.params.uploadId||"");
    if(!isUuid(id)||!isUuid(uploadId))return res.status(400).json({success:false,code:"CHAT_ATTACHMENT_INVALID",error:"Invalid upload reference."});
    try{
      const found=await pool.query("SELECT cloudinary_public_id,resource_type,delivery_type FROM marketplace_chat_uploads WHERE id=$1 AND conversation_id=$2 AND uploader_user_id=$3 AND status='pending'",[uploadId,id,req.user.id]);
      if(!found.rows.length)return res.status(404).json({success:false,code:"CHAT_UPLOAD_NOT_FOUND",error:"Pending upload not found."});
      await pool.query("DELETE FROM marketplace_chat_uploads WHERE id=$1 AND uploader_user_id=$2",[uploadId,req.user.id]);
      let cleanupPending=false;try{await deleteAsset(found.rows[0].cloudinary_public_id,found.rows[0].resource_type,found.rows[0].delivery_type);}catch{cleanupPending=true;}
      return res.json({success:true,cancelled:true,storageCleanupPending:cleanupPending});
    }catch{return res.status(500).json({success:false,code:"CHAT_UPLOAD_CANCEL_FAILED",error:"Could not cancel this upload."});}
  });

  const attachmentBodyParser=express.raw({type:"application/octet-stream",limit:MAX_ATTACHMENT_BYTES});
  router.post("/chat/conversations/:id/attachments",(req,res,next)=>{
    attachmentBodyParser(req,res,error=>{
      if(error)return res.status(error.status===413?413:400).json({success:false,code:error.status===413?"CHAT_ATTACHMENT_TOO_LARGE":"CHAT_ATTACHMENT_INVALID",error:error.status===413?"Attachment exceeds the 4 MB limit.":"Invalid attachment upload."});
      next();
    });
  },async(req,res)=>{
    const id=String(req.params.id||"");
    const clientMessageId=String(req.get("X-Client-Message-Id")||"");
    const rawName=String(req.get("X-File-Name")||"");
    let fileName="";
    try{fileName=decodeURIComponent(rawName);}catch{return res.status(400).json({success:false,code:"CHAT_ATTACHMENT_INVALID",error:"Invalid file name."});}
    fileName=fileName.replace(/[\\/]/g,"_").replace(/[\u0000-\u001f\u007f]/g,"").replace(/^\.+/,"").trim().slice(0,120);
    const caption=String(req.get("X-Message-Text")||"").trim();
    const content=req.body;
    const mimeType=detectAttachmentMime(content);
    if(!isUuid(id)||!isUuid(clientMessageId)||!fileName||!Buffer.isBuffer(content)||content.length<1||content.length>MAX_ATTACHMENT_BYTES||!mimeType||caption.length>500)
      return res.status(400).json({success:false,code:"CHAT_ATTACHMENT_INVALID",error:"Upload a supported image, PDF or audio file up to 4 MB with a valid message ID."});
    const sha256=crypto.createHash("sha256").update(content).digest("hex");
    const body=caption||("Shared a file: "+fileName);
    let client;
    let stored=null;
    try{
      client=await pool.connect();
      await client.query("BEGIN");
      const member=await client.query("SELECT id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!member.rows.length){await client.query("ROLLBACK");return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});}
      const blocked=await client.query("SELECT 1 FROM marketplace_chat_blocks b JOIN marketplace_conversations c ON c.id=$1 WHERE (b.blocker_user_id=c.buyer_user_id AND b.blocked_user_id=c.seller_user_id) OR (b.blocker_user_id=c.seller_user_id AND b.blocked_user_id=c.buyer_user_id) LIMIT 1",[id]);
      if(blocked.rows.length){await client.query("ROLLBACK");return res.status(403).json({success:false,code:"CHAT_BLOCKED",error:"Messaging is unavailable between these accounts."});}
      if(!await consumeChatRateLimit(client,req.user.id,"attachment",6)){await client.query("ROLLBACK");return res.status(429).set("Retry-After","60").json({success:false,code:"CHAT_RATE_LIMITED",error:"You are uploading files too quickly. Try again in about a minute."});}
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)",[req.user.id]);
      let message=(await client.query("INSERT INTO marketplace_messages(conversation_id,sender_user_id,body,client_message_id) VALUES($1,$2,$3,$4) ON CONFLICT(sender_user_id,client_message_id) DO NOTHING RETURNING id,sender_user_id,body,client_message_id,created_at,read_at",[id,req.user.id,body,clientMessageId])).rows[0];
      if(!message){
        const existing=(await client.query("SELECT id,sender_user_id,body,client_message_id,created_at,read_at FROM marketplace_messages WHERE conversation_id=$1 AND sender_user_id=$2 AND client_message_id=$3",[id,req.user.id,clientMessageId])).rows[0];
        if(!existing){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"CHAT_MESSAGE_ID_REUSED",error:"This message identifier was already used in another conversation."});}
        const previous=(await client.query("SELECT id,file_name,mime_type,size_bytes,sha256 FROM marketplace_message_attachments WHERE message_id=$1",[existing.id])).rows[0];
        if(previous){
          if(previous.sha256!==sha256){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"CHAT_ATTACHMENT_ID_REUSED",error:"This message identifier already has a different attachment."});}
          await client.query("COMMIT");
          return res.json({success:true,message:existing,attachment:{id:previous.id,file_name:previous.file_name,mime_type:previous.mime_type,size_bytes:previous.size_bytes}});
        }
        if(existing.body!==body){await client.query("ROLLBACK");return res.status(409).json({success:false,code:"CHAT_MESSAGE_ID_REUSED",error:"This message identifier was already used for different content."});}
        message=existing;
      }
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)",[req.user.id]);
      const dailyUsage=await client.query("SELECT COUNT(*)::int AS file_count,COALESCE(SUM(size_bytes),0)::bigint AS total_bytes FROM marketplace_message_attachments WHERE uploader_user_id=$1 AND created_at>=date_trunc('day',CURRENT_TIMESTAMP)",[req.user.id]);
      if(Number(dailyUsage.rows[0]?.file_count||0)>=20||Number(dailyUsage.rows[0]?.total_bytes||0)+content.length>50*1024*1024){await client.query("ROLLBACK");return res.status(429).set("Retry-After","3600").json({success:false,code:"CHAT_ATTACHMENT_DAILY_LIMIT",error:"Daily attachment allowance reached (20 files or 50 MB). Try again tomorrow."});}
      if(getCloudinaryConfigStatus().configured){
        const resourceType=mimeType.startsWith("image/")?"image":mimeType.startsWith("audio/")?"video":"raw";
        stored=await uploadBuffer(content,{resourceType,deliveryType:"authenticated",folder:"nkwasibwe-irhcf/marketplace-chat"});
      }
      const attachment=(stored
        ? await client.query("INSERT INTO marketplace_message_attachments(id,conversation_id,message_id,uploader_user_id,file_name,mime_type,size_bytes,sha256,content,cloudinary_public_id,cloudinary_resource_type,cloudinary_format,cloudinary_delivery_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,$10,$11,$12) RETURNING id,file_name,mime_type,size_bytes",[crypto.randomUUID(),id,message.id,req.user.id,fileName,mimeType,content.length,sha256,stored.publicId,stored.resourceType,stored.format,stored.deliveryType])
        : await client.query("INSERT INTO marketplace_message_attachments(id,conversation_id,message_id,uploader_user_id,file_name,mime_type,size_bytes,sha256,content) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,file_name,mime_type,size_bytes",[crypto.randomUUID(),id,message.id,req.user.id,fileName,mimeType,content.length,sha256,content])).rows[0];
      await client.query("UPDATE marketplace_conversations SET last_message_at=GREATEST(COALESCE(last_message_at,'epoch'::timestamptz),$2::timestamptz) WHERE id=$1",[id,message.created_at]);
      await client.query("INSERT INTO marketplace_chat_notifications(user_id,conversation_id,message_id,type) SELECT CASE WHEN c.buyer_user_id=$2 THEN c.seller_user_id ELSE c.buyer_user_id END,c.id,$3,'new_message' FROM marketplace_conversations c WHERE c.id=$1 ON CONFLICT(user_id,message_id,type) DO NOTHING",[id,req.user.id,message.id]);
      await client.query("COMMIT");
      return res.status(201).json({success:true,message,attachment});
    }catch(error){
      if(stored?.publicId){try{await deleteAsset(stored.publicId,stored.resourceType,stored.deliveryType);}catch(cleanupError){error.cleanupErrorCode=cleanupError.code||"CLOUDINARY_CLEANUP_FAILED";}}
      if(client){try{await client.query("ROLLBACK");}catch{}}
      console.error("[MARKET_CHAT] Attachment upload failed:",error);
      return res.status(500).json({success:false,code:"CHAT_ATTACHMENT_UPLOAD_FAILED",error:"Could not upload this attachment."});
    }finally{if(client)client.release();}
  });

  router.get("/chat/conversations/:id/attachments/:attachmentId",async(req,res)=>{
    const id=String(req.params.id||""),attachmentId=String(req.params.attachmentId||"");
    if(!isUuid(id)||!isUuid(attachmentId))return res.status(400).json({success:false,code:"CHAT_ATTACHMENT_INVALID",error:"Invalid attachment."});
    try{
      const result=await pool.query(`SELECT a.file_name,a.mime_type,a.content,a.cloudinary_public_id,a.cloudinary_resource_type,a.cloudinary_format,a.cloudinary_delivery_type FROM marketplace_message_attachments a
        JOIN marketplace_conversations c ON c.id=a.conversation_id
        WHERE a.id=$1 AND a.conversation_id=$2 AND (c.buyer_user_id=$3 OR c.seller_user_id=$3)`,[attachmentId,id,req.user.id]);
      if(!result.rows.length)return res.status(404).json({success:false,code:"CHAT_ATTACHMENT_NOT_FOUND",error:"Attachment not found."});
      const asset=result.rows[0];
      res.set("X-Content-Type-Options","nosniff");
      res.set("Cache-Control","private, no-store");
      if(asset.cloudinary_public_id){
        const format=String(asset.cloudinary_format||"").toLowerCase();
        if(!/^[a-z0-9]{1,12}$/.test(format))return res.status(502).json({success:false,code:"CHAT_ATTACHMENT_STORAGE_INVALID",error:"Attachment format is unavailable."});
        const signedUrl=getSignedDeliveryUrl(asset.cloudinary_public_id,format,{resourceType:asset.cloudinary_resource_type||"raw",deliveryType:asset.cloudinary_delivery_type||"authenticated",attachment:false});
        return res.redirect(302,signedUrl);
      }
      res.set("Content-Type",asset.mime_type||"application/octet-stream");
      res.set("Content-Disposition","attachment");
      return res.status(200).send(asset.content);
    }catch{return res.status(500).json({success:false,code:"CHAT_ATTACHMENT_DOWNLOAD_FAILED",error:"Could not download this attachment."});}
  });

  router.patch("/chat/conversations/:id/messages/:messageId",async(req,res)=>{
    const id=String(req.params.id||""),messageId=String(req.params.messageId||""),body=typeof req.body?.body==="string"?req.body.body.trim():"";
    if(!isUuid(id)||!isPositiveBigIntId(messageId)||!body||body.length>MAX_MESSAGE_LENGTH)
      return res.status(400).json({success:false,code:"CHAT_EDIT_INVALID",error:"Provide a valid message and conversation."});
    try{
      const result=await pool.query(`UPDATE marketplace_messages m SET body=$4,edited_at=CURRENT_TIMESTAMP
        FROM marketplace_conversations c
        WHERE m.id=$1 AND m.conversation_id=$2 AND c.id=m.conversation_id
          AND m.sender_user_id=$3 AND (c.buyer_user_id=$3 OR c.seller_user_id=$3)
          AND m.deleted_at IS NULL AND m.created_at>=CURRENT_TIMESTAMP-INTERVAL '15 minutes'
        RETURNING m.id,m.body,m.edited_at`,[messageId,id,req.user.id,body]);
      if(!result.rows.length)return res.status(404).json({success:false,code:"CHAT_MESSAGE_NOT_EDITABLE",error:"Message not found or the edit window has expired."});
      return res.json({success:true,message:result.rows[0]});
    }catch{return res.status(500).json({success:false,code:"CHAT_EDIT_FAILED",error:"Could not edit this message."});}
  });

  router.delete("/chat/conversations/:id/messages/:messageId",async(req,res)=>{
    const id=String(req.params.id||""),messageId=String(req.params.messageId||"");
    if(!isUuid(id)||!isPositiveBigIntId(messageId))return res.status(400).json({success:false,code:"CHAT_DELETE_INVALID",error:"Invalid message."});
    let client;
    try{
      client=await pool.connect();
      await client.query("BEGIN");
      const removed=await client.query(`UPDATE marketplace_messages m SET body='This message was deleted',deleted_at=CURRENT_TIMESTAMP,deleted_by=$3
        FROM marketplace_conversations c
        WHERE m.id=$1 AND m.conversation_id=$2 AND c.id=m.conversation_id
          AND m.sender_user_id=$3 AND (c.buyer_user_id=$3 OR c.seller_user_id=$3)
          AND m.deleted_at IS NULL
        RETURNING m.id`,[messageId,id,req.user.id]);
      if(!removed.rows.length){await client.query("ROLLBACK");return res.status(404).json({success:false,code:"CHAT_MESSAGE_NOT_DELETABLE",error:"Message not found or you cannot delete it."});}
      const storedAssets=await client.query("SELECT cloudinary_public_id,cloudinary_resource_type,cloudinary_delivery_type FROM marketplace_message_attachments WHERE message_id=$1 AND cloudinary_public_id IS NOT NULL",[messageId]);
      await client.query("DELETE FROM marketplace_message_reactions WHERE message_id=$1",[messageId]);
      await client.query("DELETE FROM marketplace_message_attachments WHERE message_id=$1",[messageId]);
      await client.query("COMMIT");
      let storageCleanupPending=false;
      for(const asset of storedAssets.rows){try{await deleteAsset(asset.cloudinary_public_id,asset.cloudinary_resource_type||"raw",asset.cloudinary_delivery_type||"authenticated");}catch{storageCleanupPending=true;}}
      return res.json({success:true,deleted:true,messageId,storageCleanupPending});
    }catch{
      if(client){try{await client.query("ROLLBACK");}catch{}}
      return res.status(500).json({success:false,code:"CHAT_DELETE_FAILED",error:"Could not delete this message."});
    }finally{if(client)client.release();}
  });

  router.get("/chat/conversations/:id/messages/search",async(req,res)=>{
    const id=String(req.params.id||""),query=typeof req.query.q==="string"?req.query.q.trim():"";
    if(!isUuid(id)||query.length<2||query.length>100)
      return res.status(400).json({success:false,code:"CHAT_SEARCH_INVALID",error:"Search text must contain 2 to 100 characters."});
    try{
      const member=await pool.query("SELECT id FROM marketplace_conversations WHERE id=$1 AND (buyer_user_id=$2 OR seller_user_id=$2)",[id,req.user.id]);
      if(!member.rows.length)return res.status(404).json({success:false,code:"CHAT_NOT_FOUND",error:"Conversation not found."});
      const result=await pool.query(`SELECT m.id,m.sender_user_id,(m.sender_user_id=$2) AS is_mine,m.body,m.created_at,m.edited_at,
        COALESCE((SELECT json_agg(json_build_object('id',a.id,'file_name',a.file_name,'mime_type',a.mime_type,'size_bytes',a.size_bytes)) FROM marketplace_message_attachments a WHERE a.message_id=m.id),'[]'::json) AS attachments
        FROM marketplace_messages m WHERE m.conversation_id=$1 AND m.deleted_at IS NULL
          AND (position(lower($3) in lower(m.body))>0 OR EXISTS(SELECT 1 FROM marketplace_message_attachments a WHERE a.message_id=m.id AND position(lower($3) in lower(a.file_name))>0))
        ORDER BY m.id DESC LIMIT 50`,[id,req.user.id,query]);
      return res.json({success:true,messages:result.rows});
    }catch{return res.status(500).json({success:false,code:"CHAT_SEARCH_FAILED",error:"Could not search this conversation."});}
  });


  router.get("/chat/notifications",async(req,res)=>{
    const unreadOnly=req.query.unreadOnly==="true";
    try{
      const [items,count]=await Promise.all([
        pool.query("SELECT n.id,n.conversation_id,n.message_id,n.type,n.created_at,n.read_at,m.body,m.sender_user_id,(m.sender_user_id=$1) AS is_mine,CASE WHEN m.deleted_at IS NOT NULL THEN 'This message was deleted' ELSE m.body END AS preview FROM marketplace_chat_notifications n JOIN marketplace_messages m ON m.id=n.message_id AND m.conversation_id=n.conversation_id WHERE n.user_id=$1 AND ($2::boolean=FALSE OR n.read_at IS NULL) ORDER BY n.created_at DESC,n.id DESC LIMIT 30",[req.user.id,unreadOnly]),
        pool.query("SELECT COUNT(*)::int AS unread_count FROM marketplace_chat_notifications WHERE user_id=$1 AND read_at IS NULL",[req.user.id])
      ]);
      return res.json({success:true,notifications:items.rows,unreadCount:count.rows[0]?.unread_count||0});
    }catch{return res.status(500).json({success:false,code:"CHAT_NOTIFICATIONS_FAILED",error:"Could not load notifications."});}
  });

  router.patch("/chat/notifications/:id/read",async(req,res)=>{
    const id=String(req.params.id||"");
    if(!isPositiveBigIntId(id))return res.status(400).json({success:false,code:"CHAT_NOTIFICATION_INVALID",error:"Invalid notification."});
    try{
      const result=await pool.query("UPDATE marketplace_chat_notifications SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE id=$1 AND user_id=$2 RETURNING id,read_at",[id,req.user.id]);
      if(!result.rows.length)return res.status(404).json({success:false,code:"CHAT_NOTIFICATION_NOT_FOUND",error:"Notification not found."});
      return res.json({success:true,notification:result.rows[0]});
    }catch{return res.status(500).json({success:false,code:"CHAT_NOTIFICATION_READ_FAILED",error:"Could not mark notification as read."});}
  });

  router.patch("/chat/notifications/read-all",async(req,res)=>{
    try{
      const result=await pool.query("UPDATE marketplace_chat_notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND read_at IS NULL RETURNING id",[req.user.id]);
      return res.json({success:true,markedRead:result.rowCount||result.rows.length});
    }catch{return res.status(500).json({success:false,code:"CHAT_NOTIFICATION_READ_FAILED",error:"Could not mark notifications as read."});}
  });

  return router;
}
module.exports={ensureMarketplaceChatSchema,createMarketplaceChatRouter,detectAttachmentMime};
