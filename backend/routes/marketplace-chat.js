"use strict";
const express = require("express");
const crypto = require("node:crypto");

const MAX_MESSAGE_LENGTH = 4000;
const isUuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value));
const isPositiveBigIntId = value => /^[1-9][0-9]{0,18}$/.test(String(value)) && BigInt(value) <= 9223372036854775807n;

const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const MAX_ATTACHMENTS_PER_MESSAGE = 3;
const ALLOWED_ATTACHMENT_TYPES = new Set(["image/jpeg","image/png","image/gif","image/webp","application/pdf","audio/mpeg","audio/mp4","audio/x-m4a","audio/webm","audio/ogg"]);
function safeAttachmentName(value){
  return String(value||"attachment").normalize("NFKC").replace(/[\/\\\u0000-\u001f\u007f]/g,"_").trim().slice(0,180)||"attachment";
}
function attachmentSignatureMatches(buffer,mime){
  const starts=hex=>buffer.length>=hex.length/2&&buffer.subarray(0,hex.length/2).equals(Buffer.from(hex,"hex"));
  if(mime==="image/jpeg")return starts("ffd8ff");
  if(mime==="image/png")return starts("89504e470d0a1a0a");
  if(mime==="image/gif")return buffer.subarray(0,6).toString("ascii")==="GIF87a"||buffer.subarray(0,6).toString("ascii")==="GIF89a";
  if(mime==="image/webp")return buffer.length>=12&&buffer.subarray(0,4).toString("ascii")==="RIFF"&&buffer.subarray(8,12).toString("ascii")==="WEBP";
  if(mime==="application/pdf")return buffer.subarray(0,5).toString("ascii")==="%PDF-";
  if(mime==="audio/webm")return starts("1a45dfa3");
  if(mime==="audio/ogg")return buffer.subarray(0,4).toString("ascii")==="OggS";
  if(mime==="audio/mpeg")return buffer.subarray(0,3).toString("ascii")==="ID3"||(buffer.length>1&&buffer[0]===0xff&&(buffer[1]&0xe0)===0xe0);
  if(mime==="audio/mp4"||mime==="audio/x-m4a")return buffer.length>=12&&buffer.subarray(4,8).toString("ascii")==="ftyp";
  return false;
}
function decodeAttachment(body){
  const mime=String(body?.mimeType||"").toLowerCase().trim();
  const encoded=String(body?.dataBase64||"");
  if(!ALLOWED_ATTACHMENT_TYPES.has(mime)||!encoded||encoded.length>Math.ceil(MAX_ATTACHMENT_BYTES*4/3)+8)return null;
  const base64=encoded.startsWith("data:")?encoded.slice(encoded.indexOf(",")+1):encoded;
  if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64))return null;
  const buffer=Buffer.from(base64,"base64");
  if(!buffer.length||buffer.length>MAX_ATTACHMENT_BYTES||buffer.toString("base64")!==base64)return null;
  if(!attachmentSignatureMatches(buffer,mime))return null;
  return {buffer,mimeType:mime,fileName:safeAttachmentName(body.fileName),sha256:crypto.createHash("sha256").update(buffer).digest("hex")};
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
      reply_to_message_id BIGINT REFERENCES marketplace_messages(id) ON DELETE SET NULL,
      UNIQUE(sender_user_id,client_message_id)
    );
    ALTER TABLE marketplace_messages ADD COLUMN IF NOT EXISTS reply_to_message_id BIGINT REFERENCES marketplace_messages(id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS idx_marketplace_messages_conversation ON marketplace_messages(conversation_id,id DESC);
    CREATE TABLE IF NOT EXISTS marketplace_message_attachments (
      id UUID PRIMARY KEY,
      message_id BIGINT NOT NULL,
      conversation_id UUID NOT NULL,
      uploader_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL CHECK(length(file_name) BETWEEN 1 AND 180),
      mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/gif','image/webp','application/pdf','audio/mpeg','audio/mp4','audio/x-m4a','audio/webm','audio/ogg')),
      byte_size INTEGER NOT NULL CHECK(byte_size BETWEEN 1 AND 3145728),
      sha256 CHAR(64) NOT NULL,
      content BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(message_id,conversation_id) REFERENCES marketplace_messages(id,conversation_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_message_attachments_message ON marketplace_message_attachments(message_id,created_at);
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
      const rows=await pool.query(`SELECT m.id,m.sender_user_id,(m.sender_user_id=$3) AS is_mine,m.body,m.client_message_id,m.created_at,m.read_at,m.reply_to_message_id,parent.body AS reply_to_body,parent.sender_user_id AS reply_to_sender_user_id,
        COALESCE((SELECT json_agg(json_build_object('id',a.id,'file_name',a.file_name,'mime_type',a.mime_type,'byte_size',a.byte_size,'sha256',a.sha256,'created_at',a.created_at) ORDER BY a.created_at) FROM marketplace_message_attachments a WHERE a.message_id=m.id),'[]'::json) AS attachments,
        COALESCE((SELECT json_agg(json_build_object('reaction',r.reaction,'count',r.reaction_count,'reacted_by_me',r.reacted_by_me)) FROM (
          SELECT reaction,COUNT(*)::int AS reaction_count,BOOL_OR(user_id=$3) AS reacted_by_me
          FROM marketplace_message_reactions WHERE message_id=m.id GROUP BY reaction
        ) r),'[]'::json) AS reactions
        FROM marketplace_messages m LEFT JOIN marketplace_messages parent ON parent.id=m.reply_to_message_id WHERE m.conversation_id=$1 AND ($2::bigint IS NULL OR m.id<$2) ORDER BY m.id DESC LIMIT 101`,[id,before,req.user.id]);
      const hasMore=rows.rows.length>100;
      const messages=rows.rows.slice(0,100).reverse();
      return res.json({success:true,messages,hasMore,nextBefore:hasMore?messages[0]?.id:null});
    }catch{return res.status(500).json({success:false,code:"CHAT_MESSAGES_FAILED",error:"Could not load messages."});}
  });

  router.post("/chat/conversations/:id/messages/:messageId/attachments",async(req,res)=>{
    const conversationId=String(req.params.id||""),messageId=String(req.params.messageId||"");
    const attachment=decodeAttachment(req.body);
    if(!isUuid(conversationId)||!isPositiveBigIntId(messageId)||!attachment)
      return res.status(400).json({success:false,code:"CHAT_ATTACHMENT_INVALID",error:"Choose a supported image, PDF or audio file up to 3 MB."});
    try{
      const message=await pool.query("SELECT m.id FROM marketplace_messages m JOIN marketplace_conversations c ON c.id=m.conversation_id WHERE m.id=$1 AND m.conversation_id=$2 AND m.sender_user_id=$3 AND (c.buyer_user_id=$3 OR c.seller_user_id=$3)",[messageId,conversationId,req.user.id]);
      if(!message.rows.length)return res.status(404).json({success:false,code:"CHAT_MESSAGE_NOT_FOUND",error:"Only your own message in this conversation can receive attachments."});
      const blocked=await pool.query("SELECT 1 FROM marketplace_chat_blocks b JOIN marketplace_conversations c ON c.id=$1 WHERE (b.blocker_user_id=c.buyer_user_id AND b.blocked_user_id=c.seller_user_id) OR (b.blocker_user_id=c.seller_user_id AND b.blocked_user_id=c.buyer_user_id) LIMIT 1",[conversationId]);
      if(blocked.rows.length)return res.status(403).json({success:false,code:"CHAT_BLOCKED",error:"Attachments are disabled for this conversation."});
      const count=await pool.query("SELECT COUNT(*)::int AS count FROM marketplace_message_attachments WHERE message_id=$1",[messageId]);
      if(Number(count.rows[0]?.count||0)>=MAX_ATTACHMENTS_PER_MESSAGE)return res.status(409).json({success:false,code:"CHAT_ATTACHMENT_LIMIT",error:"A message can contain at most three attachments."});
      const result=await pool.query("INSERT INTO marketplace_message_attachments(id,message_id,conversation_id,uploader_user_id,file_name,mime_type,byte_size,sha256,content) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,message_id,conversation_id,file_name,mime_type,byte_size,sha256,created_at",[crypto.randomUUID(),messageId,conversationId,req.user.id,attachment.fileName,attachment.mimeType,attachment.buffer.length,attachment.sha256,attachment.buffer]);
      return res.status(201).json({success:true,attachment:result.rows[0]});
    }catch{return res.status(500).json({success:false,code:"CHAT_ATTACHMENT_UPLOAD_FAILED",error:"Could not upload this attachment."});}
  });
  router.get("/chat/conversations/:id/attachments/:attachmentId",async(req,res)=>{
    const conversationId=String(req.params.id||""),attachmentId=String(req.params.attachmentId||"");
    if(!isUuid(conversationId)||!isUuid(attachmentId))return res.status(400).json({success:false,code:"CHAT_ATTACHMENT_ID_INVALID",error:"Invalid attachment."});
    try{
      const result=await pool.query("SELECT a.file_name,a.mime_type,a.byte_size,a.content FROM marketplace_message_attachments a JOIN marketplace_conversations c ON c.id=a.conversation_id WHERE a.id=$1 AND a.conversation_id=$2 AND (c.buyer_user_id=$3 OR c.seller_user_id=$3)",[attachmentId,conversationId,req.user.id]);
      if(!result.rows.length)return res.status(404).json({success:false,code:"CHAT_ATTACHMENT_NOT_FOUND",error:"Attachment not found."});
      const file=result.rows[0];
      res.set("Content-Type",file.mime_type);
      res.set("Content-Length",String(file.byte_size));
      res.set("Content-Disposition","inline; filename*=UTF-8''"+encodeURIComponent(file.file_name));
      res.set("X-Content-Type-Options","nosniff");
      res.set("Cache-Control","private, no-store");
      return res.status(200).send(file.content);
    }catch{return res.status(500).json({success:false,code:"CHAT_ATTACHMENT_READ_FAILED",error:"Could not open this attachment."});}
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
      const result=await pool.query(`INSERT INTO marketplace_messages(conversation_id,sender_user_id,body,client_message_id,reply_to_message_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(sender_user_id,client_message_id) DO UPDATE SET body=marketplace_messages.body WHERE marketplace_messages.conversation_id=EXCLUDED.conversation_id RETURNING id,sender_user_id,body,client_message_id,created_at,read_at,reply_to_message_id`,[id,req.user.id,body,clientMessageId,replyToMessageId]);
      if(!result.rows[0])return res.status(409).json({success:false,code:"CHAT_MESSAGE_ID_REUSED",error:"This message identifier was already used in another conversation. Retry with a new message."});
      await pool.query("UPDATE marketplace_conversations SET last_message_at=GREATEST(COALESCE(last_message_at,'epoch'::timestamptz),$2::timestamptz) WHERE id=$1",[id,result.rows[0].created_at]);
      return res.status(201).json({success:true,message:result.rows[0]});
    }catch{return res.status(500).json({success:false,code:"CHAT_SEND_FAILED",error:"Could not send this message."});}
  });
  return router;
}
module.exports={ensureMarketplaceChatSchema,createMarketplaceChatRouter};
