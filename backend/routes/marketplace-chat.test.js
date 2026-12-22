"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ensureMarketplaceChatSchema, createMarketplaceChatRouter } = require("./marketplace-chat");

const noopAuth = (_req,_res,next) => next();
const validId = "123e4567-e89b-42d3-a456-426614174000";

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode=code; return this; },
    set(name,value) { this.headers??={}; this.headers[name]=value; return this; },
    json(value) { this.body=value; return this; }
  };
}

function routeHandler(router, method, path) {
  const layer=router.stack.find(item=>item.route?.path===path && item.route.methods[method]);
  assert.ok(layer, "expected route "+method.toUpperCase()+" "+path);
  return layer.route.stack[layer.route.stack.length-1].handle;
}

test("marketplace chat schema creates account-scoped conversations and idempotent messages", async () => {
  let sql="";
  await ensureMarketplaceChatSchema({query:async value=>{sql=value;return {rows:[]};}});
  assert.match(sql,/marketplace_conversations/);
  assert.match(sql,/buyer_user_id INTEGER NOT NULL REFERENCES users\(id\)/);
  assert.match(sql,/seller_user_id INTEGER NOT NULL REFERENCES users\(id\)/);
  assert.match(sql,/marketplace_messages/);
  assert.match(sql,/UNIQUE\(sender_user_id,client_message_id\)/);
  assert.match(sql,/read_at TIMESTAMPTZ/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_message_reactions/);
  assert.match(sql,/FOREIGN KEY\(message_id,conversation_id\)/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_chat_blocks/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_chat_reports/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_chat_presence/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_chat_rate_limits/);
  assert.ok(sql.includes("PRIMARY KEY(user_id,action)"));
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_message_attachments/);
  assert.ok(sql.includes("audio/webm"));
  assert.ok(sql.includes("DROP CONSTRAINT IF EXISTS marketplace_message_attachments_mime_type_check"));
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_chat_notifications/);
  assert.ok(sql.includes("UNIQUE(user_id,message_id,type)"));
  assert.match(sql,/CREATE INDEX IF NOT EXISTS idx_marketplace_chat_notifications_unread/);
  assert.match(sql,/size_bytes BIGINT NOT NULL CHECK\(size_bytes > 0\)/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS marketplace_chat_uploads/);
  assert.match(sql,/ALTER TABLE marketplace_message_attachments ALTER COLUMN sha256 DROP NOT NULL/);
  assert.match(sql,/ALTER TABLE marketplace_message_attachments ALTER COLUMN content DROP NOT NULL/);
  assert.match(sql,/cloudinary_public_id TEXT/);
  assert.match(sql,/cloudinary_resource_type TEXT/);
  assert.match(sql,/cloudinary_format TEXT/);
  assert.match(sql,/typing_until TIMESTAMPTZ/);
  assert.match(sql,/edited_at TIMESTAMPTZ/);
  assert.match(sql,/deleted_at TIMESTAMPTZ/);
  assert.match(sql,/status TEXT NOT NULL DEFAULT 'pending'/);
  assert.equal(sql.includes("admin_note TEXT NOT NULL DEFAULT '' CHECK(length(admin_note)<=2000),\n    );"),false);
});

test("chat router requires PostgreSQL and authentication and exposes only marketplace routes", () => {
  assert.throws(()=>createMarketplaceChatRouter(),/PostgreSQL pool required/);
  assert.throws(()=>createMarketplaceChatRouter({pool:{query(){}}}),/Authentication middleware required/);
  const router=createMarketplaceChatRouter({pool:{query:async()=>({rows:[]})},authenticateToken:noopAuth});
  const paths=router.stack.filter(layer=>layer.route).map(layer=>layer.route.path);
  assert.deepEqual(paths,[
    "/chat/conversations",
    "/chat/conversations",
    "/chat/conversations/:id/messages",
    "/chat/conversations/:id/messages/:messageId/reactions",
    "/chat/conversations/:id/messages/:messageId/reactions/:reaction",
    "/chat/conversations/:id/block",
    "/chat/conversations/:id/block",
    "/chat/conversations/:id/reports",
    "/chat/admin/reports",
    "/chat/admin/reports/:id",
    "/chat/conversations/:id/messages",
    "/chat/conversations/:id/presence",
    "/chat/conversations/:id/presence",
    "/chat/conversations/:id/attachments/sign",
    "/chat/conversations/:id/attachments/:uploadId/confirm",
    "/chat/conversations/:id/attachments/:uploadId/cancel",
    "/chat/conversations/:id/attachments",
    "/chat/conversations/:id/attachments/:attachmentId",
    "/chat/conversations/:id/messages/:messageId",
    "/chat/conversations/:id/messages/:messageId",
    "/chat/conversations/:id/messages/search",
    "/chat/notifications",
    "/chat/notifications/:id/read",
    "/chat/notifications/read-all"
  ]);
});

test("marketplace direct upload rejects unsupported files before database access",async()=>{
  let called=false;
  const router=createMarketplaceChatRouter({pool:{query:async()=>{called=true;return {rows:[]};}},authenticateToken:noopAuth});
  const handler=routeHandler(router,"post","/chat/conversations/:id/attachments/sign");
  const res=response();
  await handler({params:{id:validId},user:{id:7},body:{fileName:"malware.exe",mimeType:"application/x-msdownload",sizeBytes:100}},res);
  assert.equal(res.statusCode,400);
  assert.equal(res.body.code,"CHAT_ATTACHMENT_INVALID");
  assert.equal(called,false);
});

test("message history denies non-participants before reading private messages", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:[]};}};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"get","/chat/conversations/:id/messages")(
    {params:{id:validId},query:{},user:{id:7}},res
  );
  assert.equal(res.statusCode,404);
  assert.equal(res.body.code,"CHAT_NOT_FOUND");
  assert.equal(calls.length,1);
  assert.ok(calls[0].sql.includes("buyer_user_id=$2 OR seller_user_id=$2"));
});

test("message send is participant-scoped, idempotent and advances conversation activity", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
    if(sql.startsWith("SELECT 1 FROM marketplace_chat_blocks"))return {rows:[]};
    if(sql.startsWith("INSERT INTO marketplace_chat_rate_limits"))return {rows:[{request_count:1}]};
    if(sql.startsWith("INSERT INTO marketplace_messages"))return {rows:[{id:"21",sender_user_id:7,body:"Hello",client_message_id:"123e4567-e89b-42d3-a456-426614174001",created_at:"2026-12-20T10:00:00.000Z",read_at:null}]};
    return {rows:[]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/messages")({
    params:{id:validId},body:{body:"  Hello  ",clientMessageId:"123e4567-e89b-42d3-a456-426614174001"},user:{id:7}
  },res);
  assert.equal(res.statusCode,201);
  assert.equal(res.body.message.body,"Hello");
  assert.equal(calls.length,6);
  assert.match(calls[3].sql,/ON CONFLICT\(sender_user_id,client_message_id\)/);
  assert.match(calls[3].sql,/WHERE marketplace_messages.conversation_id=EXCLUDED.conversation_id/);
  assert.deepEqual(calls[3].args.slice(0,3),[validId,7,"Hello"]);
  assert.match(calls[4].sql,/GREATEST/);
  assert.match(calls[5].sql,/INSERT INTO marketplace_chat_notifications/);
});

test("reused client message IDs from another conversation return conflict", async () => {
  const pool={query:async(sql)=>{
    if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
    if(sql.startsWith("SELECT 1 FROM marketplace_chat_blocks"))return {rows:[]};
    if(sql.startsWith("INSERT INTO marketplace_chat_rate_limits"))return {rows:[{request_count:1}]};
    if(sql.startsWith("INSERT INTO marketplace_messages"))return {rows:[]};
    throw new Error("Unexpected query");
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/messages")({
    params:{id:validId},body:{body:"Hello",clientMessageId:"123e4567-e89b-42d3-a456-426614174001"},user:{id:7}
  },res);
  assert.equal(res.statusCode,409);
  assert.equal(res.body.code,"CHAT_MESSAGE_ID_REUSED");
});


test("product conversation creation reuses the existing thread under a database lock", async () => {
  const calls=[];
  let released=false;
  const client={
    query:async(sql,args)=>{
      calls.push({sql,args});
      if(sql.startsWith("SELECT p.seller_user_id"))return {rows:[{seller_user_id:8,status:"approved"}]};
      if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
      return {rows:[]};
    },
    release(){released=true;}
  };
  const pool={query:async()=>({rows:[]}),connect:async()=>client};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations")({
    body:{productId:42},user:{id:7}
  },res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.conversationId,validId);
  assert.ok(calls.some(call=>call.sql==="BEGIN"));
  assert.ok(calls.some(call=>call.sql.includes("pg_advisory_xact_lock")));
  assert.ok(calls.some(call=>call.sql==="COMMIT"));
  assert.equal(calls.some(call=>call.sql.startsWith("INSERT INTO marketplace_conversations")),false);
  assert.equal(released,true);
});

test("a seller cannot start a product conversation with their own account", async () => {
  let released=false;
  const client={
    query:async(sql)=>sql.startsWith("SELECT p.seller_user_id")?{rows:[{seller_user_id:7,status:"approved"}]}:{rows:[]},
    release(){released=true;}
  };
  const pool={query:async()=>({rows:[]}),connect:async()=>client};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations")({
    body:{productId:42},user:{id:7}
  },res);
  assert.equal(res.statusCode,400);
  assert.equal(res.body.code,"CHAT_SELF_MESSAGE");
  assert.equal(released,true);
});


test("message history returns a bounded page and a stable older-message cursor", async () => {
  const calls=[];
  const rows=Array.from({length:101},(_,index)=>({id:String(101-index),sender_user_id:8,is_mine:false,body:"Message "+(101-index),created_at:"2026-12-20T10:00:00.000Z",read_at:null}));
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
    if(sql.startsWith("SELECT m.id,m.sender_user_id"))return {rows};
    return {rows:[]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"get","/chat/conversations/:id/messages")({
    params:{id:validId},query:{},user:{id:7}
  },res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.messages.length,100);
  assert.equal(res.body.hasMore,true);
  assert.equal(String(res.body.nextBefore),"2");
  assert.equal(String(res.body.messages[0].id),"2");
  assert.equal(String(res.body.messages.at(-1).id),"101");
  assert.match(calls[2].sql,/LIMIT 101/);
});

test("message history rejects malformed pagination cursors", async () => {
  let historyQueried=false;
  const pool={query:async(sql)=>{
    if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
    if(sql.startsWith("UPDATE marketplace_messages"))return {rows:[]};
    if(sql.startsWith("SELECT m.id,m.sender_user_id"))historyQueried=true;
    return {rows:[]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"get","/chat/conversations/:id/messages")({
    params:{id:validId},query:{before:"not-a-number"},user:{id:7}
  },res);
  assert.equal(res.statusCode,400);
  assert.equal(res.body.code,"CHAT_CURSOR_INVALID");
  assert.equal(historyQueried,false);
});


test("participants can add a supported reaction to a message in their conversation", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("INSERT INTO marketplace_message_reactions"))return {rows:[{message_id:"21",reaction:"👍"}]};
    if(sql.startsWith("SELECT 1 FROM marketplace_messages"))return {rows:[{ "?column?":1 }]};
    return {rows:[]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/messages/:messageId/reactions")({
    params:{id:validId,messageId:"21"},body:{reaction:"👍"},user:{id:7}
  },res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.added,true);
  assert.ok(calls[0].sql.includes("c.buyer_user_id=$3 OR c.seller_user_id=$3"));
  assert.deepEqual(calls[0].args,["21",validId,7,"👍"]);
});

test("reaction endpoints reject unsupported emoji without database access", async () => {
  let calls=0;
  const pool={query:async()=>{calls++;return {rows:[]};}};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/messages/:messageId/reactions")({
    params:{id:validId,messageId:"21"},body:{reaction:"🚀"},user:{id:7}
  },res);
  assert.equal(res.statusCode,400);
  assert.equal(res.body.code,"CHAT_REACTION_INVALID");
  assert.equal(calls,0);
});

test("participants can remove only their own reaction", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:[{message_id:"21"}]};}};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"delete","/chat/conversations/:id/messages/:messageId/reactions/:reaction")({
    params:{id:validId,messageId:"21",reaction:"❤️"},user:{id:7}
  },res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.removed,true);
  assert.ok(calls[0].sql.includes("r.user_id=$3 AND r.reaction=$4"));
});


test("reply must reference a message in the same conversation", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
    if(sql.startsWith("SELECT 1 FROM marketplace_chat_blocks"))return {rows:[]};
    if(sql.startsWith("SELECT id FROM marketplace_messages"))return {rows:[]};
    throw new Error("Message insert must not be reached");
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/messages")({
    params:{id:validId},
    body:{body:"Reply",clientMessageId:"123e4567-e89b-42d3-a456-426614174001",replyToMessageId:"21"},
    user:{id:7}
  },res);
  assert.equal(res.statusCode,404);
  assert.equal(res.body.code,"CHAT_REPLY_NOT_FOUND");
  assert.equal(calls.length,3);
  assert.ok(calls[2].sql.includes("conversation_id=$2"));
});

test("malformed canonical UUIDs are rejected before database access", async () => {
  let calls=0;
  const pool={query:async()=>{calls++;return {rows:[]};}};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"get","/chat/conversations/:id/messages")({
    params:{id:"not-a-real-uuid-00000000000000000000000000000000"},query:{},user:{id:7}
  },res);
  assert.equal(res.statusCode,400);
  assert.equal(res.body.code,"CHAT_ID_INVALID");
  assert.equal(calls,0);
});


test("a participant can block and unblock the other participant", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT CASE WHEN buyer_user_id"))return {rows:[{peer_id:8}]};
    if(sql.startsWith("INSERT INTO marketplace_chat_blocks"))return {rows:[{blocker_user_id:7}]};
    if(sql.startsWith("DELETE FROM marketplace_chat_blocks"))return {rows:[{blocker_user_id:7}]};
    return {rows:[]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const post=response();
  await routeHandler(router,"post","/chat/conversations/:id/block")({params:{id:validId},user:{id:7}},post);
  assert.equal(post.statusCode,200);
  assert.equal(post.body.blocked,true);
  assert.deepEqual(calls[1].args,[7,8]);
  const del=response();
  await routeHandler(router,"delete","/chat/conversations/:id/block")({params:{id:validId},user:{id:7}},del);
  assert.equal(del.statusCode,200);
  assert.equal(del.body.blocked,false);
  assert.ok(calls[3].sql.includes("blocker_user_id=$1 AND blocked_user_id=$2"));
});

test("a report is stored only for a conversation participant and an in-thread message", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT CASE WHEN buyer_user_id"))return {rows:[{peer_id:8}]};
    if(sql.startsWith("SELECT id FROM marketplace_messages"))return {rows:[{id:"21"}]};
    if(sql.startsWith("INSERT INTO marketplace_chat_reports"))return {rows:[{id:"5",status:"pending",created_at:"2026-12-20T10:00:00.000Z"}]};
    return {rows:[]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/reports")({
    params:{id:validId},body:{messageId:"21",reason:"scam",details:"Payment fraud"},user:{id:7}
  },res);
  assert.equal(res.statusCode,201);
  assert.equal(res.body.report.status,"pending");
  assert.deepEqual(calls[2].args,[validId,"21",7,8,"scam","Payment fraud"]);
});

test("blocked accounts cannot send messages", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
    if(sql.startsWith("SELECT 1 FROM marketplace_chat_blocks"))return {rows:[{blocked:true}]};
    return {rows:[]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/messages")({
    params:{id:validId},body:{body:"Hello",clientMessageId:"123e4567-e89b-42d3-a456-426614174001"},user:{id:7}
  },res);
  assert.equal(res.statusCode,403);
  assert.equal(res.body.code,"CHAT_BLOCKED");
  assert.equal(calls.length,2);
});


test("moderation report queue and decisions require configured administrator accounts", async () => {
  const previous=process.env.COMMERCE_ADMIN_USER_IDS;
  delete process.env.COMMERCE_ADMIN_USER_IDS;
  try{
    const router=createMarketplaceChatRouter({pool:{query:async()=>({rows:[]})},authenticateToken:noopAuth});
    const denied=response();
    await routeHandler(router,"get","/chat/admin/reports")({query:{},user:{id:7}},denied);
    assert.equal(denied.statusCode,403);
    assert.equal(denied.body.code,"CHAT_ADMIN_REQUIRED");
  }finally{
    if(previous===undefined)delete process.env.COMMERCE_ADMIN_USER_IDS;
    else process.env.COMMERCE_ADMIN_USER_IDS=previous;
  }
});

test("configured administrators can list and resolve moderation reports", async () => {
  const previous=process.env.COMMERCE_ADMIN_USER_IDS;
  process.env.COMMERCE_ADMIN_USER_IDS="7,9";
  try{
    const calls=[];
    const pool={query:async(sql,args)=>{
      calls.push({sql,args});
      if(sql.startsWith("SELECT r.id"))return {rows:[{id:"5",status:"pending",reason:"scam"}]};
      if(sql.startsWith("UPDATE marketplace_chat_reports"))return {rows:[{id:"5",status:"resolved",admin_note:"Reviewed",reviewed_by:7}]};
      return {rows:[]};
    }};
    const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
    const list=response();
    await routeHandler(router,"get","/chat/admin/reports")({query:{status:"pending",limit:"25"},user:{id:7}},list);
    assert.equal(list.statusCode,200);
    assert.equal(list.body.reports[0].reason,"scam");
    assert.deepEqual(calls[0].args,["pending",25]);
    const update=response();
    await routeHandler(router,"patch","/chat/admin/reports/:id")({
      params:{id:"5"},body:{status:"resolved",adminNote:"Reviewed"},user:{id:7}
    },update);
    assert.equal(update.statusCode,200);
    assert.equal(update.body.report.status,"resolved");
    assert.deepEqual(calls[1].args,["5","resolved","Reviewed",7]);
  }finally{
    if(previous===undefined)delete process.env.COMMERCE_ADMIN_USER_IDS;
    else process.env.COMMERCE_ADMIN_USER_IDS=previous;
  }
});


test("participants can publish a bounded typing heartbeat", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
    if(sql.startsWith("SELECT 1 FROM marketplace_chat_blocks"))return {rows:[]};
    if(sql.startsWith("INSERT INTO marketplace_chat_presence"))return {rows:[{last_seen_at:"2026-12-21T10:00:00.000Z"}]};
    throw new Error("Unexpected query");
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/presence")({
    params:{id:validId},body:{typing:true},user:{id:7}
  },res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.success,true);
  assert.match(calls[2].sql,/INTERVAL '8 seconds'/);
  assert.deepEqual(calls[2].args,[validId,7,true]);
});

test("presence cannot be read by outsiders or across blocked conversations", async () => {
  let calls=0;
  const outsiderPool={query:async()=>{calls++;return {rows:[]};}};
  const outsiderRouter=createMarketplaceChatRouter({pool:outsiderPool,authenticateToken:noopAuth});
  const outsider=response();
  await routeHandler(outsiderRouter,"get","/chat/conversations/:id/presence")({
    params:{id:validId},user:{id:99}
  },outsider);
  assert.equal(outsider.statusCode,404);
  assert.equal(calls,1);

  const blockedPool={query:async(sql)=>{
    if(sql.startsWith("SELECT CASE WHEN buyer_user_id"))return {rows:[{peer_id:8}]};
    if(sql.startsWith("SELECT 1 FROM marketplace_chat_blocks"))return {rows:[{blocked:true}]};
    throw new Error("Presence must not be queried after a block");
  }};
  const blockedRouter=createMarketplaceChatRouter({pool:blockedPool,authenticateToken:noopAuth});
  const blocked=response();
  await routeHandler(blockedRouter,"get","/chat/conversations/:id/presence")({
    params:{id:validId},user:{id:7}
  },blocked);
  assert.equal(blocked.statusCode,403);
  assert.equal(blocked.body.code,"CHAT_BLOCKED");
});

test("invalid presence updates are rejected before database access", async () => {
  let calls=0;
  const router=createMarketplaceChatRouter({pool:{query:async()=>{calls++;return {rows:[]};}},authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/presence")({
    params:{id:validId},body:{typing:"yes"},user:{id:7}
  },res);
  assert.equal(res.statusCode,400);
  assert.equal(res.body.code,"CHAT_PRESENCE_INVALID");
  assert.equal(calls,0);
});


test("unsupported attachment formats are rejected before database access", async () => {
  let connects=0;
  const router=createMarketplaceChatRouter({
    pool:{query:async()=>({rows:[]}),connect:async()=>{connects++;throw new Error("Database must not be reached");}},
    authenticateToken:noopAuth
  });
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/attachments")({
    params:{id:validId},
    body:Buffer.from("<script>alert(1)</script>"),
    headers:{"x-client-message-id":"123e4567-e89b-42d3-a456-426614174001","x-file-name":"attack.html"},
    get(name){return this.headers[String(name).toLowerCase()];},
    user:{id:7}
  },res);
  assert.equal(res.statusCode,400);
  assert.equal(res.body.code,"CHAT_ATTACHMENT_INVALID");
  assert.equal(connects,0);
});

test("attachment downloads are restricted to conversation participants", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:[]};}};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"get","/chat/conversations/:id/attachments/:attachmentId")({
    params:{id:validId,attachmentId:"123e4567-e89b-42d3-a456-426614174001"},user:{id:99}
  },res);
  assert.equal(res.statusCode,404);
  assert.ok(calls[0].sql.includes("c.buyer_user_id=$3 OR c.seller_user_id=$3"));
});


test("only the author can edit a message within the edit window", async () => {
  let sqlSeen="";
  const pool={query:async(sql,args)=>{sqlSeen=sql;return {rows:[{id:"21",body:args[3],edited_at:"2026-12-21T10:00:00.000Z"}]};}};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"patch","/chat/conversations/:id/messages/:messageId")({
    params:{id:validId,messageId:"21"},body:{body:"Updated message"},user:{id:7}
  },res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.message.body,"Updated message");
  assert.match(sqlSeen,/m.sender_user_id=\$3/);
  assert.match(sqlSeen,/INTERVAL '15 minutes'/);
});

test("message search is participant-scoped and bounded", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
    return {rows:[{id:"21",body:"Updated message"}]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"get","/chat/conversations/:id/messages/search")({
    params:{id:validId},query:{q:"Updated"},user:{id:7}
  },res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.messages.length,1);
  assert.deepEqual(calls[1].args,[validId,7,"Updated"]);
  assert.match(calls[1].sql,/LIMIT 50/);
});

test("message search rejects short terms before database access", async () => {
  let calls=0;
  const router=createMarketplaceChatRouter({pool:{query:async()=>{calls++;return {rows:[]};}},authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"get","/chat/conversations/:id/messages/search")({
    params:{id:validId},query:{q:"x"},user:{id:7}
  },res);
  assert.equal(res.statusCode,400);
  assert.equal(res.body.code,"CHAT_SEARCH_INVALID");
  assert.equal(calls,0);
});

test("message deletion requires the author and removes attached content", async () => {
  const calls=[];
  const client={
    query:async(sql,args)=>{
      calls.push({sql,args});
      if(sql.startsWith("UPDATE marketplace_messages"))return {rows:[{id:"21"}]};
      return {rows:[]};
    },
    release(){}
  };
  const pool={query:async()=>({rows:[]}),connect:async()=>client};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"delete","/chat/conversations/:id/messages/:messageId")({
    params:{id:validId,messageId:"21"},user:{id:7}
  },res);
  assert.equal(res.statusCode,200);
  assert.ok(calls.some(call=>call.sql.startsWith("DELETE FROM marketplace_message_attachments")));
  assert.ok(calls.some(call=>call.sql.startsWith("DELETE FROM marketplace_message_reactions")));
  assert.ok(calls.some(call=>call.sql==="COMMIT"));
});


test("notification inbox is scoped to the signed-in account", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT n.id"))return {rows:[{id:"12",conversation_id:validId,preview:"New message"}]};
    return {rows:[{unread_count:1}]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"get","/chat/notifications")({
    query:{unreadOnly:"true"},user:{id:7}
  },res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.notifications.length,1);
  assert.equal(res.body.unreadCount,1);
  assert.deepEqual(calls[0].args,[7,true]);
  assert.match(calls[0].sql,/n.user_id=\$1/);
});

test("notification read updates cannot cross account boundaries", async () => {
  let sqlSeen="",argsSeen=[];
  const router=createMarketplaceChatRouter({
    pool:{query:async(sql,args)=>{sqlSeen=sql;argsSeen=args;return {rows:[]};}},
    authenticateToken:noopAuth
  });
  const res=response();
  await routeHandler(router,"patch","/chat/notifications/:id/read")({
    params:{id:"12"},user:{id:7}
  },res);
  assert.equal(res.statusCode,404);
  assert.ok(sqlSeen.includes("WHERE id=$1 AND user_id=$2"));
  assert.deepEqual(argsSeen,["12",7]);
});

test("mark all notifications read only affects the current account", async () => {
  let sqlSeen="",argsSeen=[];
  const router=createMarketplaceChatRouter({
    pool:{query:async(sql,args)=>{sqlSeen=sql;argsSeen=args;return {rows:[{id:"12"}],rowCount:1};}},
    authenticateToken:noopAuth
  });
  const res=response();
  await routeHandler(router,"patch","/chat/notifications/read-all")({user:{id:7}},res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.markedRead,1);
  assert.ok(sqlSeen.includes("WHERE user_id=$1 AND read_at IS NULL"));
  assert.deepEqual(argsSeen,[7]);
});


test("notification inbox is scoped to the signed-in account", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT n.id"))return {rows:[{id:"12",conversation_id:validId,preview:"New message"}]};
    return {rows:[{unread_count:1}]};
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"get","/chat/notifications")({query:{unreadOnly:"true"},user:{id:7}},res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.notifications.length,1);
  assert.equal(res.body.unreadCount,1);
  assert.deepEqual(calls[0].args,[7,true]);
  assert.ok(calls[0].sql.includes("n.user_id=$1"));
});

test("notification read updates cannot cross account boundaries", async () => {
  let sqlSeen="",argsSeen=[];
  const router=createMarketplaceChatRouter({
    pool:{query:async(sql,args)=>{sqlSeen=sql;argsSeen=args;return {rows:[]};}},
    authenticateToken:noopAuth
  });
  const res=response();
  await routeHandler(router,"patch","/chat/notifications/:id/read")({params:{id:"12"},user:{id:7}},res);
  assert.equal(res.statusCode,404);
  assert.ok(sqlSeen.includes("WHERE id=$1 AND user_id=$2"));
  assert.deepEqual(argsSeen,["12",7]);
});

test("mark all notifications read only affects the current account", async () => {
  let sqlSeen="",argsSeen=[];
  const router=createMarketplaceChatRouter({
    pool:{query:async(sql,args)=>{sqlSeen=sql;argsSeen=args;return {rows:[{id:"12"}],rowCount:1};}},
    authenticateToken:noopAuth
  });
  const res=response();
  await routeHandler(router,"patch","/chat/notifications/read-all")({user:{id:7}},res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.markedRead,1);
  assert.ok(sqlSeen.includes("WHERE user_id=$1 AND read_at IS NULL"));
  assert.deepEqual(argsSeen,[7]);
});


test("message rate limit returns 429 before inserting another message", async () => {
  const calls=[];
  const pool={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT id FROM marketplace_conversations"))return {rows:[{id:validId}]};
    if(sql.startsWith("SELECT 1 FROM marketplace_chat_blocks"))return {rows:[]};
    if(sql.startsWith("INSERT INTO marketplace_chat_rate_limits"))return {rows:[]};
    throw new Error("Message insertion must not run after rate limit.");
  }};
  const router=createMarketplaceChatRouter({pool,authenticateToken:noopAuth});
  const res=response();
  await routeHandler(router,"post","/chat/conversations/:id/messages")({
    params:{id:validId},body:{body:"Too fast",clientMessageId:"123e4567-e89b-42d3-a456-426614174099"},user:{id:7}
  },res);
  assert.equal(res.statusCode,429);
  assert.equal(res.body.code,"CHAT_RATE_LIMITED");
  assert.equal(res.headers["Retry-After"],"60");
});


test("WebM audio signature is recognized for browser voice notes", () => {
  const { detectAttachmentMime } = require("./marketplace-chat");
  assert.equal(detectAttachmentMime(Buffer.from([0x1a,0x45,0xdf,0xa3,0x9f,0x42,0x82,0x84,0x77,0x65,0x62,0x6d])), "audio/webm");
});

test("unknown audio containers are rejected by signature validation", () => {
  const { detectAttachmentMime } = require("./marketplace-chat");
  assert.equal(detectAttachmentMime(Buffer.from("audio/webm; codecs=opus")), null);
});

test("legacy attachment MIME detection recognizes WAV and MP4 file signatures", () => {
  const { detectAttachmentMime } = require("./marketplace-chat");
  const wav = Buffer.alloc(12);
  wav.write("RIFF",0,"ascii");
  wav.write("WAVE",8,"ascii");
  assert.equal(detectAttachmentMime(wav), "audio/wav");
  const mp4 = Buffer.alloc(12);
  mp4.write("ftyp",4,"ascii");
  assert.equal(detectAttachmentMime(mp4), "video/mp4");
});

test("Cloudinary attachment delivery is inline so image, video and PDF previews can render", () => {
  const source = require("node:fs").readFileSync(require.resolve("./marketplace-chat"), "utf8");
  assert.match(source, /getSignedDeliveryUrl\(asset\.cloudinary_public_id,format,\{resourceType:asset\.cloudinary_resource_type\|\|"raw",deliveryType:asset\.cloudinary_delivery_type\|\|"authenticated",attachment:false\}\)/);
});
