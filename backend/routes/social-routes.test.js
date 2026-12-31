"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createSocialRouter, ensureSocialSchema } = require("./social-routes");

async function withServer(app, run) {
  const server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  try { await run("http://127.0.0.1:"+server.address().port); }
  finally { await new Promise(resolve=>server.close(resolve)); }
}
function appFor(pool, authenticated=true) {
  const app=express();
  app.use(express.json());
  app.use("/api/social",createSocialRouter({pool,authenticateToken:(req,res,next)=>{
    if(!authenticated) return res.status(401).json({success:false,error:"Unauthorized"});
    req.user={id:7}; next();
  }}));
  return app;
}
test("social router requires pool and auth middleware",()=>{
  assert.throws(()=>createSocialRouter({}),/database pool/);
  assert.throws(()=>createSocialRouter({pool:{query(){} }}),/authentication middleware/);
});
test("profile update validates display name and HTTPS avatar",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/profile",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({displayName:""})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/profile",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({displayName:"Test",avatarUrl:"http://bad.example"})});
    assert.equal(r.status,400);
    assert.equal(calls.length,0);
  });
});
test("social APIs reject unauthenticated requests",async()=>{
  await withServer(appFor({query:async()=>({rows:[]})},false),async base=>{
    const r=await fetch(base+"/api/social/feed");
    assert.equal(r.status,401);
  });
});
test("post creation requires text or media and limits media URL scheme",async()=>{
  const pool={query:async()=>({rows:[{id:"1",author_id:7,body:"hello",media:[],visibility:"public"}]})};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/posts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:" "})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/posts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"hi",media:[{url:"javascript:alert(1)"}]})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/posts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"hi"})});
    assert.equal(r.status,201);
  });
});
test("feed clamps pagination and only uses parameterized query",async()=>{
  let params,sql;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/feed?limit=1000&beforeId=12");
    assert.equal(r.status,200);
    assert.equal(params[2],50);
    assert.equal(params[1],12);
    assert.match(sql,/NOT EXISTS/);
  });
});
test("schema helper requires a database pool",()=>{
  assert.throws(()=>ensureSocialSchema(),/database pool/);
});

test("social schema creates owner-bound resumable media upload tickets",async()=>{
  let sql="";
  await ensureSocialSchema({query:async value=>{sql=value;return {rows:[]};}});
  assert.match(sql,/CREATE TABLE IF NOT EXISTS social_media_uploads/);
  assert.match(sql,/owner_id INTEGER NOT NULL REFERENCES users\(id\) ON DELETE CASCADE/);
  assert.match(sql,/expected_bytes BIGINT NOT NULL/);
  assert.match(sql,/cloudinary_public_id TEXT NOT NULL UNIQUE/);
  assert.match(sql,/document_category TEXT/);
  assert.match(sql,/profile_document_id BIGINT REFERENCES social_profile_documents/);
  assert.match(sql,/actual_bytes BIGINT/);
  assert.match(sql,/status TEXT NOT NULL DEFAULT 'pending'/);
  assert.match(sql,/expires_at TIMESTAMPTZ NOT NULL/);
});

test("conversation messages are hidden from non-members",async()=>{
  const pool={query:async(sql,params)=>{
    if(/FROM social_conversation_members WHERE conversation_id=\$1 AND user_id=\$2/.test(sql)) return {rows:[]};
    throw new Error("Unexpected query");
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/42/messages");
    assert.equal(r.status,404);
    const data=await r.json();
    assert.equal(data.success,false);
  });
});
test("opening a conversation records delivery for incoming messages and returns group delivery counts",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members WHERE conversation_id=\$1 AND user_id=\$2/.test(sql))return {rows:[{ok:1}]};
    if(/SELECT recent\.id/.test(sql))return {rows:[{id:"31",sender_id:8,delivered_count:2,recipient_count:3}]};
    if(/UPDATE social_conversation_members SET last_read_at/.test(sql))return {rows:[{last_read_at:"2026-12-21T09:00:00Z"}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages");
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.messages[0].delivered_count,2);
    assert.equal(data.messages[0].recipient_count,3);
    assert.match(statements[1].sql,/INSERT INTO social_message_deliveries/);
    assert.match(statements[1].sql,/RETURNING message_id/);
    assert.match(statements[2].sql,/AS delivered_count/);
    assert.match(statements[1].sql,/ORDER BY id DESC LIMIT \$3/);
    assert.deepEqual(statements[1].params,["12",null,50,7]);
  });
});

test("message creation rejects empty body before database access",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/42/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"   "})});
    assert.equal(r.status,400);
    assert.equal(called,false);
  });
});
test("conversation listing is scoped to the authenticated member",async()=>{
  let sql,params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations");
    assert.equal(r.status,200);
    assert.match(sql,/mine\.user_id=\$1/);
    assert.deepEqual(params,[7]);
  });
});


test("feed supports privacy-scoped following, trending ranking and parameterized discovery search",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/feed?sort=trending&q=Kigali");
    assert.equal(r.status,200);
    assert.match(sql,/p\.author_id=\$1 OR EXISTS\(SELECT 1 FROM social_follows/);
    assert.match(sql,/POSITION\(LOWER\(\$5\) IN LOWER\(p\.body\)\)/);
    assert.match(sql,/score_r/);
    assert.deepEqual(params,[7,null,20,"trending","Kigali"]);
  });
});
test("feed response query exposes the current user's selected reaction",async()=>{
  let sql="";
  const pool={query:async(q)=>{sql=q;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/feed");
    assert.equal(r.status,200);
    assert.match(sql,/AS my_reaction/);
  });
});

test("repost requires a visible original, preserves its audience, and prevents duplicates",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/SELECT p\.id,p\.author_id,p\.visibility FROM social_posts/.test(sql))return {rows:[{id:"9",author_id:8,visibility:"friends"}]};
    if(/SELECT id FROM social_posts WHERE author_id=\$1 AND shared_post_id=\$2/.test(sql))return {rows:[]};
    if(/INSERT INTO social_posts\(author_id,body,media,visibility,shared_post_id\)/.test(sql))return {rows:[{id:"21",author_id:7,body:"My note",visibility:"friends",shared_post_id:"9"}]};
    throw new Error("Unexpected query: "+sql);
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/posts/9/repost",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"My note"})});
    assert.equal(r.status,201);
    const data=await r.json();
    assert.equal(data.post.shared_post_id,"9");
    assert.equal(calls[2].params[2],"friends");
    assert.match(calls[0].sql,/social_blocks/);
  });
});
test("repost rejects an inaccessible original and an existing repost",async()=>{
  let mode="hidden";
  const pool={query:async(sql)=>{
    if(/SELECT p\.id,p\.author_id,p\.visibility FROM social_posts/.test(sql))return {rows:mode==="hidden"?[]:[{id:"9",author_id:8,visibility:"public"}]};
    if(/SELECT id FROM social_posts WHERE author_id=\$1 AND shared_post_id=\$2/.test(sql))return {rows:[{id:"21"}]};
    throw new Error("Unexpected query");
  }};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/posts/9/repost",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(r.status,404);
    mode="duplicate";
    r=await fetch(base+"/api/social/posts/9/repost",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(r.status,409);
  });
});
test("reaction endpoint saves supported reactions and removes a reaction with none",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT id FROM social_posts p WHERE id=\$1/.test(sql)) return {rows:[{id:"9"}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/posts/9/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"love"})});
    assert.equal(r.status,200);
    assert.equal((await r.json()).reaction,"love");
    r=await fetch(base+"/api/social/posts/9/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"none"})});
    assert.equal(r.status,200);
    assert.equal((await r.json()).reaction,null);
    assert.ok(statements.some(item=>/INSERT INTO social_post_reactions/.test(item.sql)));
    assert.ok(statements.some(item=>/DELETE FROM social_post_reactions/.test(item.sql)));
  });
});

test("friends list is scoped to the signed-in user and excludes blocked relationships",async()=>{
  let sql,params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:8,display_name:"Friend"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/friends");
    assert.equal(r.status,200);
    assert.deepEqual((await r.json()).friends,[{id:8,display_name:"Friend"}]);
    assert.match(sql,/mine\.follower_id=\$1/);
    assert.match(sql,/NOT EXISTS/);
    assert.deepEqual(params,[7]);
  });
});

test("declining a friend request only changes the recipient's pending request",async()=>{
  let sql,params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:12,status:"declined"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/friend-requests/12/decline",{method:"POST"});
    assert.equal(r.status,200);
    assert.match(sql,/recipient_id=\$2 AND status='pending'/);
    assert.deepEqual(params,["12",7]);
  });
});

test("direct media upload signing validates metadata before contacting storage",async()=>{
  let called=false; const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/uploads/sign",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"page.html",mimeType:"text/html",sizeBytes:20,purpose:"chat"})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/uploads/sign",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"huge.mp4",mimeType:"video/mp4",sizeBytes:1024*1024*1024*3,purpose:"watch"})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/uploads/sign",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"x.mp4",mimeType:"video/mp4",sizeBytes:100,purpose:"not-a-purpose"})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/uploads/sign",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"certificate.pdf",mimeType:"application/pdf",sizeBytes:100,purpose:"document",category:"unknown",title:"Certificate"})});
    assert.equal(r.status,400);
    assert.equal(called,false);
  });
});
test("direct media upload tickets require an authenticated user",async()=>{
  const app=appFor({query:async()=>({rows:[]})},false);
  await withServer(app,async base=>{
    const r=await fetch(base+"/api/social/uploads/sign",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"x.png",mimeType:"image/png",sizeBytes:100,purpose:"chat"})});
    assert.equal(r.status,401);
  });
});
test("media upload rejects unsupported types and mismatched file signatures",async()=>{
  let called=false; const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/media",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"x.exe",mimeType:"application/x-msdownload",dataBase64:Buffer.from("MZ").toString("base64")})});
    assert.equal(r.status,415);
    r=await fetch(base+"/api/social/media",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"x.png",mimeType:"image/png",dataBase64:Buffer.from("not png").toString("base64")})});
    assert.equal(r.status,415); assert.equal(called,false);
  });
});
test("media upload persists a validated small PNG and returns a first-party URL",async()=>{
  let sql,params; const png=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]);
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"17",file_name:"photo.png",mime_type:"image/png",byte_size:png.length,created_at:"now"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/media",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"photo.png",mimeType:"image/png",dataBase64:png.toString("base64")})});
    assert.equal(r.status,201); const data=await r.json(); assert.equal(data.media.url,"/api/social/media/17/content");
    assert.match(sql,/INSERT INTO social_media_assets/); assert.equal(params[0],7); assert.deepEqual(params[4],png);
  });
});
test("profile document upload stores validated PDF bytes when Cloudinary is not configured",async()=>{
  let sql,params;
  const pdf=Buffer.from("%PDF-1.7\nminimal test pdf");
  const pool={query:async(q,p)=>{
    sql=q;params=p;
    return {rows:[{id:"29",category:"certificate",title:"Course certificate",file_name:"certificate.pdf",mime_type:"application/pdf",byte_size:pdf.length,created_at:"now"}]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/profile/documents",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({category:"certificate",title:"Course certificate",fileName:"certificate.pdf",mimeType:"application/pdf",dataBase64:pdf.toString("base64")})});
    assert.equal(r.status,201);
    const data=await r.json();
    assert.equal(data.document.id,"29");
    assert.match(sql,/INSERT INTO social_profile_documents/);
    assert.equal(params[0],7);
    assert.deepEqual(params[6],pdf);
  });
});
test("profile document content is private and returned from legacy database storage",async()=>{
  const pdf=Buffer.from("%PDF-1.7\nprivate");
  const pool={query:async(sql,params)=>{
    assert.match(sql,/FROM social_profile_documents/);
    assert.deepEqual(params,["29",7]);
    return {rows:[{file_name:"private.pdf",mime_type:"application/pdf",content:pdf,cloudinary_public_id:null}]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/profile/documents/29/content");
    assert.equal(r.status,200);
    assert.equal(r.headers.get("content-type"),"application/pdf");
    assert.match(r.headers.get("content-disposition"),/attachment/);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),pdf);
  });
});
test("media content is not returned to users without ownership or a visible post",async()=>{
  const pool={query:async()=>({rows:[]})};
  await withServer(appFor(pool),async base=>{const r=await fetch(base+"/api/social/media/17/content");assert.equal(r.status,404);});
});


test("message editing is restricted to the authenticated sender",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};
    if(/UPDATE social_messages SET body/.test(sql))return {rows:[{id:"4",body:"edited"}]};
    throw new Error("Unexpected query");
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/4",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({body:"edited"})});
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/sender_id=\$4/);
    assert.deepEqual(statements[1].params,["4","12","edited",7]);
  });
});

test("message reaction requires conversation membership and supports removal",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members mine/.test(sql))return {rows:[{ok:1}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/conversations/12/messages/4/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"love"})});
    assert.equal(r.status,200);
    r=await fetch(base+"/api/social/conversations/12/messages/4/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"none"})});
    assert.equal(r.status,200);
    assert.ok(statements.some(x=>/INSERT INTO social_message_reactions/.test(x.sql)));
    assert.ok(statements.some(x=>/DELETE FROM social_message_reactions/.test(x.sql)));
  });
});

test("message thread retrieval is member-scoped and excludes expired or hidden replies",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};
    if(/SELECT id,conversation_id,sender_id,body,created_at,edited_at,media FROM social_messages/.test(sql))return {rows:[{id:"90",conversation_id:"12",sender_id:7,body:"Root"}]};
    if(/reply_to_message_id=\$2/.test(sql))return {rows:[{id:"91",conversation_id:"12",sender_id:8,body:"Reply",reply_to_message_id:"90"}]};
    throw new Error("Unexpected query: "+sql);
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/90/thread");
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.root.id,"90");
    assert.equal(data.reply_count,1);
    assert.equal(data.replies[0].reply_to_message_id,"90");
    assert.match(statements[1].sql,/NOT EXISTS/);
    assert.match(statements[2].sql,/expires_at IS NULL OR expires_at>NOW\(\)/);
    assert.match(statements[2].sql,/NOT EXISTS/);
    assert.deepEqual(statements[2].params,["12","90",7]);
  });
});

test("message threads are not visible to non-members",async()=>{
  let calls=0;
  const pool={query:async()=>{calls++;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/90/thread");
    assert.equal(r.status,404);
    assert.equal(calls,1);
  });
});

test("message replies reject invalid targets before database access",async()=>{
  let called=false;const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"reply",replyToMessageId:"bad"})});
    assert.equal(r.status,400);assert.equal(called,false);
  });
});


test("presence heartbeat is authenticated and persists the current user's last-seen time",async()=>{
  let sql,params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{last_seen_at:"now"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/presence/heartbeat",{method:"POST"});
    assert.equal(r.status,200);
    assert.match(sql,/INSERT INTO social_presence/);
    assert.deepEqual(params,[7]);
    assert.equal((await r.json()).success,true);
  });
});

test("conversation presence is only visible to conversation members",async()=>{
  let calls=0;
  const pool={query:async(sql)=>{
    calls++;
    if(/FROM social_conversation_members WHERE conversation_id/.test(sql))return {rows:[]};
    throw new Error("Unexpected query");
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/presence");
    assert.equal(r.status,404);
    assert.equal(calls,1);
  });
});

test("typing indicators require membership and upsert the authenticated user only",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/typing",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({isTyping:true})});
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/INSERT INTO social_typing/);
    assert.deepEqual(statements[1].params,["12",7]);
  });
});

test("typing status is scoped to conversation members and expires stale typing records",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};
    return {rows:[{user_id:8}]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/typing");
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/INTERVAL '8 seconds'/);
    assert.deepEqual((await r.json()).typingUsers,[8]);
  });
});


test("message attachment IDs are validated before database access",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"photo",mediaAssetIds:["bad"]})});
    assert.equal(r.status,400);
    assert.equal(called,false);
  });
});

test("message attachments must belong to the authenticated sender and are persisted as metadata",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members WHERE conversation_id/.test(sql))return {rows:[{ok:1}]};
    if(/SELECT 1 FROM social_blocks/.test(sql))return {rows:[]};
    if(/SELECT id,file_name,mime_type,byte_size FROM social_media_assets/.test(sql))return {rows:[{id:"31",file_name:"voice.webm",mime_type:"audio/webm",byte_size:1024}]};
    if(/INSERT INTO social_messages/.test(sql))return {rows:[{id:"55",media:JSON.parse(params[4])}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"Voice note",mediaAssetIds:[31]})});
    assert.equal(r.status,201);
    assert.match(statements.find(x=>/SELECT id,file_name/.test(x.sql)).sql,/owner_id=\$1/);
    assert.deepEqual(statements.find(x=>/SELECT id,file_name/.test(x.sql)).params,[7,[31]]);
    const data=await r.json();
    assert.equal(data.message.media[0].url,"/api/social/messages/media/31/content");
  });
});

test("message attachment content is hidden from non-members",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/messages/media/31/content");
    assert.equal(r.status,404);
    assert.match(sql,/social_conversation_members/);
    assert.deepEqual(params,["31",7]);
  });
});

test("message attachment content is hidden when its message was deleted for the requesting member",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/messages/media/31/content");
    assert.equal(r.status,404);
    assert.match(sql,/social_message_hidden_for/);
    assert.match(sql,/hidden\.message_id=msg\.id/);
    assert.match(sql,/hidden\.user_id=\$2/);
    assert.deepEqual(params,["31",7]);
  });
});


test("media upload accepts a valid WebM voice-note signature",async()=>{
  let sql,params;
  const webm=Buffer.from([26,69,223,163,1,2,3,4]);
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"44",file_name:"voice.webm",mime_type:"audio/webm",byte_size:webm.length,created_at:"now"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/media",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"voice.webm",mimeType:"audio/webm",dataBase64:webm.toString("base64")})});
    assert.equal(r.status,201);
    assert.match(sql,/INSERT INTO social_media_assets/);
    assert.equal(params[2],"audio/webm");
  });
});


test("message attachment bytes are delivered to a conversation member",async()=>{
  const bytes=Buffer.from("voice-data");
  let sql="";
  const pool={query:async(q)=>{sql=q;return {rows:[{file_name:"voice.webm",mime_type:"audio/webm",content:bytes}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/messages/media/31/content");
    assert.equal(r.status,200);
    assert.equal(r.headers.get("content-type"),"audio/webm");
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes);
    assert.match(sql,/member\.user_id=\$2/);
  });
});

test("new messages inherit the sender's disappearing timer and persist expiry",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{statements.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};
    if(/SELECT 1 FROM social_blocks/.test(sql))return {rows:[]};
    if(/SELECT disappearing_seconds FROM social_conversation_preferences/.test(sql))return {rows:[{disappearing_seconds:300}]};
    if(/INSERT INTO social_messages\(conversation_id,sender_id,body,reply_to_message_id,media,expires_at\)/.test(sql))return {rows:[{id:"31",expires_at:"2026-12-21T09:05:00Z"}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"This will disappear"})});
    assert.equal(r.status,201);
    const data=await r.json();assert.equal(data.message.expires_at,"2026-12-21T09:05:00Z");
    const insert=statements.find(item=>/INSERT INTO social_messages\(conversation_id,sender_id,body,reply_to_message_id,media,expires_at\)/.test(item.sql));
    assert.equal(insert.params[5],300);
    assert.match(insert.sql,/INTERVAL '1 second'/);
  });
});

test("message creation rejects an attachment owned by another account",async()=>{
  const pool={query:async(sql)=>{
    if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};
    if(/SELECT 1 FROM social_blocks/.test(sql))return {rows:[]};
    if(/SELECT disappearing_seconds FROM social_conversation_preferences/.test(sql))return {rows:[]};
    if(/SELECT id,file_name,mime_type,byte_size FROM social_media_assets/.test(sql))return {rows:[]};
    throw new Error("Unexpected query");
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"attachment",mediaAssetIds:[31]})});
    assert.equal(r.status,404);
  });
});


test("group member list is visible only to current conversation members",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{user_id:7,display_name:"Owner",role:"owner"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/members");
    assert.equal(r.status,200);
    assert.match(sql,/mine\.user_id=\$2/);
    assert.deepEqual(params,["12",7]);
    assert.equal((await r.json()).members[0].role,"owner");
  });
});

test("group rename is limited to owner or admin membership",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"12",title:"New name",is_group:true}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({title:"New name"})});
    assert.equal(r.status,200);
    assert.match(sql,/m\.role IN \('owner','admin'\)/);
    assert.deepEqual(params,["12",7,"New name"]);
  });
});

test("group member addition checks admin permission and creates ordinary members",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{
    statements.push({sql:q,params:p});
    if(/SELECT c\.id FROM social_conversations/.test(q))return {rows:[{id:"12"}]};
    if(/SELECT 1 FROM social_blocks/.test(q))return {rows:[]};
    if(/INSERT INTO social_conversation_members/.test(q))return {rows:[{conversation_id:"12",user_id:8,role:"member"}]};
    throw new Error("Unexpected query");
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/members",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({memberId:8})});
    assert.equal(r.status,201);
    assert.match(statements[0].sql,/actor\.role IN \('owner','admin'\)/);
    assert.match(statements[2].sql,/SELECT \$1,\$2,'member'/);
    assert.match(statements[1].sql,/social_conversation_members/);
    assert.deepEqual(statements[2].params,["12",8]);
  });
});

test("only the group owner can change a non-owner member role",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{user_id:8,role:"admin"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/members/8/role",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({role:"admin"})});
    assert.equal(r.status,200);
    assert.match(sql,/actor\.role='owner'/);
    assert.match(sql,/target\.role<>'owner'/);
    assert.deepEqual(params,["12",7,"8","admin"]);
  });
});

test("group members can leave but the owner must transfer ownership first",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/members/7",{method:"DELETE"});
    assert.equal(r.status,404);
    assert.match(sql,/target\.role<>'owner'/);
    assert.deepEqual(params,["12",7,"7"]);
  });
});


test("group ownership transfer is restricted to the current owner and updates both roles",async()=>{
  const statements=[];
  const client={
    query:async(sql,params)=>{
      statements.push({sql,params});
      if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};
      return {rows:[]};
    },
    release(){}
  };
  const pool={query:async()=>({rows:[]}),connect:async()=>client};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/transfer-ownership",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({memberId:8})});
    assert.equal(r.status,200);
    assert.equal((await r.json()).ownerId,8);
    assert.ok(statements.some(x=>/SET role='admin'/.test(x.sql)));
    assert.ok(statements.some(x=>/SET role='owner'/.test(x.sql)));
    assert.ok(statements.some(x=>x.sql==="COMMIT"));
  });
});

test("social schema migration adds group roles and promotes conversation creators",async()=>{
  let sql="";
  await ensureSocialSchema({query:async(q)=>{sql=q;return {rows:[]};}});
  assert.match(sql,/ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member'/);
  assert.match(sql,/conv\.created_by=m\.user_id/);
});


test("new groups assign owner role to creator and member role to invitees",async()=>{
  const statements=[];
  const client={
    query:async(sql,params)=>{
      statements.push({sql,params});
      if(/INSERT INTO social_conversations/.test(sql))return {rows:[{id:"12",title:"Team",is_group:true,created_by:7}]};
      return {rows:[]};
    },
    release(){}
  };
  const pool={
    query:async(sql)=>{if(/SELECT id FROM users/.test(sql))return {rows:[{id:8},{id:9}]};return {rows:[]};},
    connect:async()=>client
  };
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({participantIds:[8,9],title:"Team"})});
    assert.equal(r.status,201);
    assert.equal((await r.json()).conversation.my_role,"owner");
    const memberInsert=statements.find(x=>/INSERT INTO social_conversation_members/.test(x.sql));
    assert.match(memberInsert.sql,/CASE WHEN member_id=\$3 THEN 'owner' ELSE 'member' END/);
    assert.deepEqual(memberInsert.params,["12",[7,8,9],7]);
  });
});


test("stories reject empty content, invalid audiences and duplicate media IDs before writes",async()=>{
  let calls=0;const pool={query:async()=>{calls++;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/stories",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:" "})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/stories",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"hello",visibility:"everyone"})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/stories",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({mediaIds:[31,31]})});
    assert.equal(r.status,400);
    assert.equal(calls,0);
  });
});

test("story creation verifies uploaded media ownership and persists 24-hour expiry",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{
    statements.push({sql:q,params:p});
    if(/SELECT story_default_audience FROM social_privacy_settings/.test(q))return {rows:[{story_default_audience:"private"}]};
    if(/SELECT id,file_name,mime_type,byte_size FROM social_media_assets/.test(q))return {rows:[{id:"31",file_name:"story.png",mime_type:"image/png",byte_size:1024}]};
    return {rows:[{id:"42",author_id:7,body:"",media:JSON.parse(p[2]),visibility:p[3],expires_at:"tomorrow"}]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/stories",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({mediaIds:[31]})});
    assert.equal(r.status,201);
    assert.match(statements[0].sql,/story_default_audience/);
    assert.match(statements[1].sql,/owner_id=\$1/);
    assert.match(statements[2].sql,/NOW\(\)\+INTERVAL '24 hours'/);
    const data=await r.json();
    assert.equal(data.story.media[0].url,"/api/social/media/31/content");
    assert.equal(data.story.visibility,"private");
    assert.equal(statements[1].params[0],7);
  });
});

test("story feed excludes expired and blocked stories and enforces audience visibility",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/stories");
    assert.equal(r.status,200);
    assert.match(sql,/s\.expires_at>NOW\(\)/);
    assert.match(sql,/social_blocks/);
    assert.match(sql,/social_follows/);
    assert.deepEqual(params,[7]);
  });
});

test("users can delete only their own stories",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"42"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/stories/42",{method:"DELETE"});
    assert.equal(r.status,200);
    assert.match(sql,/author_id=\$2/);
    assert.deepEqual(params,["42",7]);
  });
});

test("story media is readable by eligible viewers through the authenticated media route",async()=>{
  let sql="",params;
  const bytes=Buffer.from("story-media");
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{file_name:"story.png",mime_type:"image/png",content:bytes}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/media/31/content");
    assert.equal(r.status,200);
    assert.match(sql,/social_stories/);
    assert.deepEqual(params,["31",7]);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes);
  });
});


test("media upload accepts a valid Ogg voice-note signature",async()=>{
  let sql,params;
  const ogg=Buffer.from("OggSvoice-note-data");
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"45",file_name:"voice-note.ogg",mime_type:"audio/ogg",byte_size:ogg.length,created_at:"now"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/media",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({fileName:"voice-note.ogg",mimeType:"audio/ogg",dataBase64:ogg.toString("base64")})});
    assert.equal(r.status,201);
    assert.match(sql,/INSERT INTO social_media_assets/);
    assert.equal(params[2],"audio/ogg");
  });
});


test("call creation requires both conversation participants and persists a short-lived invite",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{
    statements.push({sql:q,params:p});
    if(/SELECT user_id FROM social_conversation_members/.test(q))return {rows:[{user_id:7},{user_id:8}]};
    if(/SELECT 1 FROM social_blocks/.test(q))return {rows:[]};
    if(/INSERT INTO social_calls/.test(q))return {rows:[{id:"91",conversation_id:"12",caller_id:7,callee_id:8,call_type:"audio",status:"ringing"}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/calls",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({targetUserId:8,callType:"audio"})});
    assert.equal(r.status,201);
    assert.match(statements[0].sql,/social_conversation_members/);
    assert.match(statements[2].sql,/status='expired'/);
    assert.match(statements[3].sql,/INTERVAL '60 seconds'/);
    assert.equal((await r.json()).call.id,"91");
  });
});

test("call history is private to participants and paginates newest calls",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[
    {id:"99",peer_name:"Alex",direction:"incoming",call_type:"audio",status:"rejected",result:"missed",duration_seconds:0},
    {id:"98",peer_name:"Sam",direction:"outgoing",call_type:"video",status:"ended",result:"ended",duration_seconds:42}
  ]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/calls/history?limit=1&beforeId=100");
    assert.equal(r.status,200);
    assert.match(sql,/\(c\.caller_id=\$1 OR c\.callee_id=\$1\)/);
    assert.match(sql,/c\.id<\$2::bigint/);
    assert.match(sql,/JOIN users u ON u\.id=CASE WHEN c\.caller_id=\$1/);
    assert.match(sql,/ORDER BY c\.created_at DESC,c\.id DESC LIMIT \$3/);
    assert.deepEqual(params,[7,"100",2]);
    const data=await r.json();
    assert.equal(data.calls.length,1);
    assert.equal(data.calls[0].peer_name,"Alex");
    assert.equal(data.calls[0].result,"missed");
    assert.equal(data.nextBeforeId,"99");
  });
});

test("call history rejects malformed pagination cursors before querying",async()=>{
  let called=false;
  await withServer(appFor({query:async()=>{called=true;return {rows:[]};}}),async base=>{
    const r=await fetch(base+"/api/social/calls/history?beforeId=not-an-id");
    assert.equal(r.status,400);assert.equal(called,false);
  });
});

test("incoming call list is restricted to unexpired ringing calls for the callee",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/calls/incoming");
    assert.equal(r.status,200);
    assert.match(sql,/callee_id=\$1/);
    assert.match(sql,/JOIN users u ON u.id=c.caller_id/);
    assert.match(sql,/expires_at>NOW\(\)/);
    assert.deepEqual(params,[7]);
  });
});

test("only the invited callee can accept an unexpired ringing call",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"91",status:"accepted"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/calls/91/accept",{method:"POST"});
    assert.equal(r.status,200);
    assert.match(sql,/callee_id=\$2/);
    assert.match(sql,/status='ringing'/);
    assert.deepEqual(params,["91",7]);
  });
});

test("only call participants can send valid bounded signaling payloads",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{
    statements.push({sql:q,params:p});
    if(/SELECT caller_id,callee_id,status FROM social_calls/.test(q))return {rows:[{caller_id:7,callee_id:8,status:"ringing"}]};
    if(/INSERT INTO social_call_signals/.test(q))return {rows:[{id:"101",created_at:"now"}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/calls/91/signals",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({signalType:"offer",payload:{type:"offer",sdp:"v=0"}})});
    assert.equal(r.status,201);
    assert.deepEqual(statements[1].params,["91",7,"offer",JSON.stringify({type:"offer",sdp:"v=0"})]);
  });
});

test("caller cannot submit the recipient's answer",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[{caller_id:7,callee_id:8,status:"ringing"}]};}};
  await withServer(appFor(pool),async base=>{
    const denied=await fetch(base+"/api/social/calls/91/signals",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({signalType:"answer",payload:{type:"answer"}})});
    assert.equal(denied.status,403);
    assert.equal(called,true);
  });
});

test("call signal polling returns only signals from the other participant after the cursor",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{
    statements.push({sql:q,params:p});
    if(/SELECT status FROM social_calls/.test(q))return {rows:[{status:"accepted"}]};
    return {rows:[{id:"103",sender_id:8,signal_type:"answer",payload:{type:"answer"}}]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/calls/91/signals?afterId=100");
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/sender_id<>\$2/);
    assert.deepEqual(statements[1].params,["91",7,100]);
    const data=await r.json();assert.equal(data.callStatus,"accepted");assert.equal(data.signals[0].signal_type,"answer");
  });
});

test("social schema creates private call sessions and signaling records",async()=>{
  let sql="";
  await ensureSocialSchema({query:async(q)=>{sql=q;return {rows:[]};}});
  assert.match(sql,/CREATE TABLE IF NOT EXISTS social_calls/);
  assert.match(sql,/idx_social_calls_one_active_per_conversation/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS social_call_signals/);
});


test("call signal polling rejects users who are not call participants",async()=>{
  const pool={query:async()=>({rows:[]})};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/calls/91/signals");
    assert.equal(r.status,404);
  });
});

test("oversized call signaling payloads are rejected before database access",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/calls/91/signals",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({signalType:"offer",payload:{sdp:"x".repeat(17000)}})});
    assert.equal(r.status,413);
    assert.equal(called,false);
  });
});


test("only the invited recipient can answer a call",async()=>{
  let insertCalled=false;
  const pool={query:async(q)=>{if(/SELECT caller_id,callee_id,status FROM social_calls/.test(q))return {rows:[{caller_id:7,callee_id:8,status:"ringing"}]};if(/INSERT INTO social_call_signals/.test(q))insertCalled=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/calls/91/signals",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({signalType:"answer",payload:{type:"answer"}})});
    assert.equal(r.status,403);
    assert.equal(insertCalled,false);
  });
});

test("call end requests are limited to the caller or callee",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"91"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/calls/91/end",{method:"POST"});
    assert.equal(r.status,200);
    assert.match(sql,/caller_id=\$2 OR callee_id=\$2/);
    assert.deepEqual(params,["91",7]);
  });
});


test("channel creation stores owner membership and returns owner role",async()=>{
  const statements=[];
  const client={query:async(q,p)=>{statements.push({sql:q,params:p});if(/INSERT INTO social_channels/.test(q))return {rows:[{id:"70",owner_id:7,name:"Creators",description:"Build together",visibility:"private"}]};return {rows:[]};},release(){}};
  const pool={query:async()=>({rows:[]}),connect:async()=>client};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"Creators",description:"Build together",visibility:"private"})});
    assert.equal(r.status,201);
    const data=await r.json();assert.equal(data.channel.my_role,"owner");
    assert.ok(statements.some(x=>/social_channel_members/.test(x.sql)&&/owner/.test(x.sql)));
    assert.ok(statements.some(x=>x.sql==="COMMIT"));
  });
});

test("channel directory returns public channels and private channels only to members",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels");
    assert.equal(r.status,200);
    assert.match(sql,/c.visibility='public' OR mine.user_id=\$1/);
    assert.deepEqual(params,[7,""]);
  });
});

test("channel directory search filters by name or description with a bounded query",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels?q="+encodeURIComponent("  Creators  "));
    assert.equal(r.status,200);
    assert.match(sql,/c\.name ILIKE '%'\|\|\$2\|\|'%'/);
    assert.match(sql,/c\.description ILIKE/);
    assert.deepEqual(params,[7,"Creators"]);
  });
});

test("users can join public channels but cannot self-join private channels",async()=>{
  let sql="";
  const pool={query:async(q)=>{sql=q;return {rows:[{channel_id:"70",user_id:7,role:"member"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/join",{method:"POST"});
    assert.equal(r.status,201);
    assert.match(sql,/visibility='public'/);
  });
});

test("private channel posts are protected by membership checks",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts");
    assert.equal(r.status,404);
    assert.match(sql,/visibility='public' OR EXISTS/);
    assert.deepEqual(params,["70",7]);
  });
});

test("only channel members can publish posts",async()=>{
  let sql="";
  const pool={query:async(q)=>{sql=q;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"Hello community"})});
    assert.equal(r.status,403);
    assert.match(sql,/social_channel_members/);
  });
});

test("channel posts are created for members and reject empty content",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{statements.push({sql:q,params:p});if(/SELECT 1 FROM social_channel_members/.test(q))return {rows:[{ok:1}]};if(/INSERT INTO social_channel_posts/.test(q))return {rows:[{id:"99",channel_id:"70",author_id:7,body:"Hello",created_at:"now"}]};return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const empty=await fetch(base+"/api/social/channels/70/posts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:" "})});
    assert.equal(empty.status,400);
    const r=await fetch(base+"/api/social/channels/70/posts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"Hello"})});
    assert.equal(r.status,201);
    assert.deepEqual(statements[1].params,["70",7,"Hello"]);
  });
});

test("channel moderators can delete member posts but cannot promote themselves",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"99"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99",{method:"DELETE"});
    assert.equal(r.status,200);
    assert.match(sql,/role IN \('owner','moderator'\)/);
    assert.deepEqual(params,["99","70",7]);
  });
});

test("only channel owners can transfer ownership to existing members",async()=>{
  const statements=[];
  const client={query:async(q,p)=>{statements.push({sql:q,params:p});if(/SELECT 1 FROM social_channel_members/.test(q))return {rows:[{ok:1}]};return {rows:[]};},release(){}};
  const pool={query:async()=>({rows:[]}),connect:async()=>client};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/transfer-ownership",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({memberId:8})});
    assert.equal(r.status,200);
    assert.ok(statements.some(x=>/role='owner'/.test(x.sql)));
    assert.ok(statements.some(x=>/UPDATE social_channels SET owner_id/.test(x.sql)));
  });
});

test("social schema creates channel membership and post tables",async()=>{
  let sql="";
  await ensureSocialSchema({query:async(q)=>{sql=q;return {rows:[]};}});
  assert.match(sql,/CREATE TABLE IF NOT EXISTS social_channels/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS social_channel_members/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS social_channel_posts/);
});


test("message search validates query length before database access",async()=>{
  let called=false;const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/search?q=x");
    assert.equal(r.status,400);assert.equal(called,false);
  });
});

test("message search is scoped to conversation members and uses literal substring matching",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{statements.push({sql:q,params:p});if(/SELECT 1 FROM social_conversation_members/.test(q))return {rows:[{ok:1}]};return {rows:[{id:"77",body:"hello world"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/search?q=hello");
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/strpos\(lower\(body\),lower\(\$2\)\)>0/);
    assert.deepEqual(statements[1].params,["12","hello"]);
  });
});

test("pinned message list is available only to conversation members",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/pinned");
    assert.equal(r.status,404);
    assert.match(sql,/social_conversation_members/);
    assert.deepEqual(params,["12",7]);
  });
});

test("message pinning is allowed for direct participants and group moderators only",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"77",pinned_at:"now",pinned_by:7}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/77/pin",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({pinned:true})});
    assert.equal(r.status,200);
    assert.match(sql,/c\.is_group=FALSE OR m\.role IN \('owner','admin'\)/);
    assert.deepEqual(params,["12",7,"77",true]);
  });
});

test("conversation mute preferences require membership and upsert per-user state",async()=>{
  const statements=[];
  const mutedUntil=new Date(Date.now()+60*60*1000).toISOString();
  const pool={query:async(q,p)=>{statements.push({sql:q,params:p});if(/SELECT 1 FROM social_conversation_members/.test(q))return {rows:[{ok:1}]};return {rows:[{muted_until:mutedUntil,is_muted:true}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/preferences",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({mutedUntil})});
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/ON CONFLICT\(conversation_id,user_id\) DO UPDATE/);
    assert.match(statements[1].sql,/CASE WHEN \$5 THEN EXCLUDED\.muted_until/);
    assert.deepEqual(statements[1].params,["12",7,mutedUntil,null,true]);
  });
});

test("disappearing message timer validates allowed durations and stores per-user preference",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{statements.push({sql,params});if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};return {rows:[{muted_until:null,is_muted:false,disappearing_seconds:300}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/preferences",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({mutedUntil:null,disappearingSeconds:300})});
    assert.equal(r.status,200);
    const data=await r.json();assert.equal(data.disappearingSeconds,300);
    assert.match(statements[1].sql,/disappearing_seconds=COALESCE/);
    assert.deepEqual(statements[1].params,["12",7,null,300,true]);
  });
});

test("unsupported disappearing message duration is rejected before database access",async()=>{
  let called=false;const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/preferences",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({disappearingSeconds:42})});
    assert.equal(r.status,400);assert.equal(called,false);
  });
});

test("invalid mute expiry is rejected before database access",async()=>{
  let called=false;const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/preferences",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({mutedUntil:"not-a-date"})});
    assert.equal(r.status,400);assert.equal(called,false);
  });
});

test("social schema adds pinned-message fields and per-user conversation preferences",async()=>{
  let sql="";
  await ensureSocialSchema({query:async(q)=>{sql=q;return {rows:[]};}});
  assert.match(sql,/ADD COLUMN IF NOT EXISTS pinned_at/);
  assert.match(sql,/ADD COLUMN IF NOT EXISTS expires_at/);
  assert.match(sql,/disappearing_seconds INTEGER NOT NULL DEFAULT 0/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS social_conversation_preferences/);
});


test("channel post listing includes reaction summaries and comment counts",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{statements.push({sql:q,params:p});if(/SELECT 1 FROM social_channels/.test(q))return {rows:[{ok:1}]};return {rows:[{id:"99",comment_count:2,reaction_counts:{like:3},my_reaction:"like"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts");
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/social_channel_post_reactions/);
    assert.match(statements[1].sql,/social_channel_post_comments/);
    assert.deepEqual(statements[1].params,["70",7]);
    assert.equal((await r.json()).posts[0].my_reaction,"like");
  });
});

test("channel post comments require membership before writing",async()=>{
  let sql="";
  const pool={query:async(q)=>{sql=q;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99/comments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"Nice post"})});
    assert.equal(r.status,403);
    assert.match(sql,/social_channel_members/);
  });
});

test("channel members can comment on existing posts",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{statements.push({sql:q,params:p});if(/SELECT 1 FROM social_channel_members/.test(q))return {rows:[{ok:1}]};return {rows:[{id:"111",post_id:"99",author_id:7,body:"Nice post"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99/comments",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"Nice post"})});
    assert.equal(r.status,201);
    assert.match(statements[1].sql,/p.channel_id=\$2/);
    assert.deepEqual(statements[1].params,["99","70",7,"Nice post"]);
  });
});

test("channel comments are readable only when the viewer can access the channel",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99/comments");
    assert.equal(r.status,404);
    assert.match(sql,/visibility='public' OR EXISTS/);
    assert.deepEqual(params,["70",7]);
  });
});

test("channel authors and moderators can remove comments",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"111"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99/comments/111",{method:"DELETE"});
    assert.equal(r.status,200);
    assert.match(sql,/role IN \('owner','moderator'\)/);
    assert.match(sql,/post\.channel_id=\$4/);
    assert.deepEqual(params,["111","99",7,"70"]);
  });
});

test("channel members can set and remove one reaction per post",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{statements.push({sql:q,params:p});if(/SELECT 1 FROM social_channel_members/.test(q))return {rows:[{ok:1}]};return {rows:[{reaction:"love"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"love"})});
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/ON CONFLICT\(post_id,user_id\) DO UPDATE/);
    assert.deepEqual(statements[1].params,["99","70",7,"love"]);
  });
});

test("channel reactions reject unsupported values before database access",async()=>{
  let called=false;const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"fire"})});
    assert.equal(r.status,400);assert.equal(called,false);
  });
});

test("social schema creates channel post reactions and comments",async()=>{
  let sql="";
  await ensureSocialSchema({query:async(q)=>{sql=q;return {rows:[]};}});
  assert.match(sql,/CREATE TABLE IF NOT EXISTS social_channel_post_reactions/);
  assert.match(sql,/CREATE TABLE IF NOT EXISTS social_channel_post_comments/);
});


test("channel comment listing verifies the post belongs to the requested channel",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{statements.push({sql:q,params:p});if(/SELECT 1 FROM social_channels/.test(q))return {rows:[{ok:1}]};return {rows:[{id:"111",body:"Comment"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99/comments");
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/post\.channel_id=\$2/);
    assert.deepEqual(statements[1].params,["99","70"]);
  });
});


test("channel owner can promote or demote non-owner members",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{user_id:8,role:"moderator"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/members/8/role",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({role:"moderator"})});
    assert.equal(r.status,200);
    assert.match(sql,/actor\.role='owner'/);
    assert.match(sql,/target\.role<>'owner'/);
    assert.deepEqual(params,["70",7,"8","moderator"]);
  });
});

test("channel moderators cannot change member roles",async()=>{
  let sql="";
  const pool={query:async(q)=>{sql=q;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/members/8/role",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({role:"moderator"})});
    assert.equal(r.status,404);
    assert.match(sql,/actor\.role='owner'/);
  });
});

test("channel moderator can remove regular members but cannot remove another moderator",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{user_id:8}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/members/8",{method:"DELETE"});
    assert.equal(r.status,200);
    assert.match(sql,/actor\.role='owner' OR \(actor\.role='moderator' AND target\.role='member'\)/);
    assert.deepEqual(params,["70",7,"8"]);
  });
});

test("channel owner cannot be removed by member-removal endpoint",async()=>{
  let sql="";
  const pool={query:async(q)=>{sql=q;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/members/7",{method:"DELETE"});
    assert.equal(r.status,404);
    assert.match(sql,/target\.role<>'owner'/);
  });
});


test("live conversation event stream requires membership and authentication",async()=>{
  const pool={query:async()=>({rows:[]})};
  await withServer(appFor(pool),async base=>{
    const denied=await fetch(base+"/api/social/events?conversationId=70");
    assert.equal(denied.status,404);
  });
  await withServer(appFor(pool,false),async base=>{
    const denied=await fetch(base+"/api/social/events?conversationId=70");
    assert.equal(denied.status,401);
  });
});

test("live conversation event stream emits newly created messages to members",async()=>{
  const message={id:"501",conversation_id:"70",sender_id:7,body:"Live hello",created_at:"2026-12-21T00:00:00Z"};
  const pool={query:async(sql)=>{
    if(/SELECT user_id FROM social_conversation_members/.test(sql))return {rows:[{user_id:7},{user_id:8}]};
    if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};
    if(/INSERT INTO social_messages/.test(sql))return {rows:[message]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const controller=new AbortController();
    const stream=await fetch(base+"/api/social/events?conversationId=70",{signal:controller.signal});
    assert.equal(stream.status,200);
    assert.match(stream.headers.get("content-type"),/text\/event-stream/);
    const reader=stream.body.getReader(),decoder=new TextDecoder();
    let ready=decoder.decode((await reader.read()).value);
    assert.match(ready,/event: ready/);
    const sent=await fetch(base+"/api/social/conversations/70/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"Live hello"})});
    assert.equal(sent.status,201);
    const chunk=await reader.read();ready+=decoder.decode(chunk.value||new Uint8Array());
    assert.match(ready,/event: message\.created/);
    assert.match(ready,/Live hello/);
    controller.abort();
  });
});


test("live conversation stream broadcasts message reaction changes",async()=>{
  const pool={query:async(sql)=>{
    if(/SELECT user_id FROM social_conversation_members/.test(sql))return {rows:[{user_id:7}]};
    if(/SELECT 1 FROM social_conversation_members WHERE conversation_id/.test(sql))return {rows:[{ok:1}]};
    if(/SELECT 1 FROM social_conversation_members mine JOIN social_messages/.test(sql))return {rows:[{ok:1}]};
    if(/INSERT INTO social_message_reactions/.test(sql))return {rows:[]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const controller=new AbortController();
    const stream=await fetch(base+"/api/social/events?conversationId=70",{signal:controller.signal});
    const reader=stream.body.getReader(),decoder=new TextDecoder();
    let frame=decoder.decode((await reader.read()).value);
    assert.match(frame,/event: ready/);
    const response=await fetch(base+"/api/social/conversations/70/messages/501/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"love"})});
    assert.equal(response.status,200);
    const next=await reader.read();frame+=decoder.decode(next.value||new Uint8Array());
    assert.match(frame,/event: message\.reaction_updated/);
    assert.match(frame,/"reaction":"love"/);
    controller.abort();
  });
});


test("read receipts are visible only to conversation members and report each member's last-read message",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};
    return {rows:[{user_id:8,last_read_at:"2026-12-21T09:00:00Z",last_read_message_id:"501"}]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/read-receipts");
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.receipts[0].last_read_message_id,"501");
    assert.match(statements[1].sql,/msg\.created_at<=m\.last_read_at/);
    assert.match(statements[1].sql,/m\.user_id<>\$2/);
    assert.match(statements[1].sql,/read_receipts_enabled/);
    assert.deepEqual(statements[1].params,["12",7]);
  });
});

test("read receipts do not disclose participants to non-members",async()=>{
  let calls=0;
  const pool={query:async()=>{calls++;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/read-receipts");
    assert.equal(r.status,404);
    assert.equal(calls,1);
  });
});


test("conversation listing includes unread message counts scoped to the current member's last-read timestamp",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"12",unread_count:3}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations");
    assert.equal(r.status,200);
    assert.equal((await r.json()).conversations[0].unread_count,3);
    assert.match(sql,/unread\.sender_id<>\$1/);
    assert.match(sql,/unread\.created_at>mine\.last_read_at/);
    assert.deepEqual(params,[7]);
  });
});

test("message deletion for me hides only the requesting member's copy",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};if(/INSERT INTO social_message_hidden_for/.test(sql))return {rows:[{message_id:"31"}]};throw new Error("Unexpected query");}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/31",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({scope:"for_me"})});
    assert.equal(r.status,200);
    assert.deepEqual(await r.json(),{success:true,scope:"for_me",messageId:"31"});
    assert.match(calls[1].sql,/INSERT INTO social_message_hidden_for/);
    assert.deepEqual(calls[1].params,["31","12",7]);
  });
});

test("delete for everyone is limited to the message sender",async()=>{
  let updateSql="",updateParams;
  const pool={query:async(sql,params)=>{if(/SELECT 1 FROM social_conversation_members/.test(sql))return {rows:[{ok:1}]};if(/UPDATE social_messages SET body='This message was deleted'/.test(sql)){updateSql=sql;updateParams=params;return {rows:[{id:"31",conversation_id:"12",sender_id:7,body:"This message was deleted"}]};}throw new Error("Unexpected query");}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/31",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({scope:"everyone"})});
    assert.equal(r.status,200);
    assert.match(updateSql,/sender_id=\$3/);
    assert.deepEqual(updateParams,["31","12",7]);
    assert.equal((await r.json()).message.body,"This message was deleted");
  });
});

test("message deletion rejects an invalid scope",async()=>{
  const pool={query:async()=>{throw new Error("No database query expected");}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/31",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({scope:"all"})});
    assert.equal(r.status,400);
  });
});

test("message forwarding requires membership in both conversations and creates a text-only copy",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});
    if(/SELECT conversation_id FROM social_conversation_members/.test(sql))return {rows:[{conversation_id:"12"},{conversation_id:"13"}]};
    if(/SELECT 1 FROM social_blocks/.test(sql))return {rows:[]};
    if(/SELECT 1 FROM social_blocks b JOIN/.test(sql))return {rows:[]};
    if(/SELECT id,body FROM social_messages/.test(sql))return {rows:[{id:"31",body:"Hello from source"}]};
    if(/INSERT INTO social_messages\(conversation_id,sender_id,body,forwarded_from_message_id,expires_at\)/.test(sql))return {rows:[{id:"41",conversation_id:"13",sender_id:7,body:"Hello from source",forwarded_from_message_id:"31",media:[]}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/13/messages/31/forward",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sourceConversationId:"12"})});
    assert.equal(r.status,201);
    const data=await r.json();
    assert.equal(data.message.forwarded_from_message_id,"31");
    assert.equal(data.message.body,"Hello from source");
    assert.deepEqual(data.message.media,[]);
    const insert=calls.find(c=>/INSERT INTO social_messages\(conversation_id,sender_id,body,forwarded_from_message_id,expires_at\)/.test(c.sql));
    assert.deepEqual(insert.params,["13",7,"Hello from source","31"]);
  });
});

test("message forwarding rejects a user who is not a member of both conversations",async()=>{
  const pool={query:async(sql)=>{if(/SELECT conversation_id FROM social_conversation_members/.test(sql))return {rows:[{conversation_id:"12"}]};throw new Error("No further query expected");}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/13/messages/31/forward",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sourceConversationId:"12"})});
    assert.equal(r.status,404);
  });
});

test("message forwarding rejects same source and destination conversation",async()=>{
  const pool={query:async()=>{throw new Error("No database query expected");}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/12/messages/31/forward",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sourceConversationId:"12"})});
    assert.equal(r.status,400);
  });
});

test("privacy settings reject invalid values and update only allowlisted fields",async()=>{
  let sql="",params=[];
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{profile_visibility:"friends",online_status_visibility:"nobody",read_receipts_enabled:false,story_default_audience:"friends",allow_friend_requests:"everyone",searchable:true}]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/settings/privacy",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({online_status_visibility:"all",isAdmin:true})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/settings/privacy",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({profile_visibility:"friends",online_status_visibility:"nobody",read_receipts_enabled:false})});
    assert.equal(r.status,200);
    assert.match(sql,/INSERT INTO social_privacy_settings/);
    assert.deepEqual(params,[7,"friends","nobody",false]);
    assert.equal((await r.json()).privacy.read_receipts_enabled,false);
  });
});
test("privacy settings read safe defaults for accounts without saved preferences",async()=>{
  const pool={query:async()=>({rows:[]})};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/settings/privacy");
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.privacy.profile_visibility,"public");
    assert.equal(data.privacy.online_status_visibility,"friends");
    assert.equal(data.privacy.read_receipts_enabled,true);
  });
});
test("moderation report queue is fail-closed and review decisions are moderator-scoped",async()=>{
  const previous=process.env.SOCIAL_MODERATOR_USER_IDS;
  process.env.SOCIAL_MODERATOR_USER_IDS="7,99";
  try{
    const statements=[];
    const pool={query:async(sql,params)=>{
      statements.push({sql,params});
      if(/SELECT r\.id,r\.reporter_id/.test(sql))return {rows:[{id:"12",status:"pending",reason:"spam"}]};
      if(/UPDATE social_reports SET status/.test(sql))return {rows:[{id:"12",status:params[1],reviewed_by:params[2],moderator_note:params[3]}]};
      return {rows:[]};
    }};
    await withServer(appFor(pool),async base=>{
      let r=await fetch(base+"/api/social/moderation/reports");
      assert.equal(r.status,200);
      let data=await r.json();
      assert.equal(data.reports[0].id,"12");
      r=await fetch(base+"/api/social/moderation/reports/12",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"actioned",moderatorNote:"Reviewed and handled"})});
      assert.equal(r.status,200);
      data=await r.json();
      assert.equal(data.report.status,"actioned");
      assert.deepEqual(statements[1].params,["12","actioned",7,"Reviewed and handled"]);
      r=await fetch(base+"/api/social/moderation/reports?status=invalid");
      assert.equal(r.status,400);
    });
    const app=express();app.use(express.json());
    app.use("/api/social",createSocialRouter({pool:{query:async()=>({rows:[]})},authenticateToken:(req,res,next)=>{req.user={id:8};next();}}));
    await withServer(app,async base=>{
      const r=await fetch(base+"/api/social/moderation/reports");
      assert.equal(r.status,403);
    });
  }finally{
    if(previous===undefined)delete process.env.SOCIAL_MODERATOR_USER_IDS;else process.env.SOCIAL_MODERATOR_USER_IDS=previous;
  }
});
test("reports validate reason and resource membership before storing",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{statements.push({sql,params});if(/FROM social_messages msg JOIN social_conversation_members/.test(sql))return {rows:[{id:"42",sender_id:9}]};if(/INSERT INTO social_action_limits/.test(sql))return {rows:[{action_count:1}]};if(/INSERT INTO social_reports/.test(sql))return {rows:[{id:"5",reason:"harassment",status:"pending"}]};return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/reports",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({resourceType:"message",resourceId:"42",reason:"bad"})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/reports",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({resourceType:"message",resourceId:"42",reason:"harassment",details:"Please review"})});
    assert.equal(r.status,201);
    assert.match(statements[0].sql,/social_conversation_members/);
    assert.match(statements[1].sql,/INSERT INTO social_action_limits/);
    assert.deepEqual(statements[1].params,[7]);
    assert.match(statements[2].sql,/INSERT INTO social_reports/);
    assert.deepEqual(statements[2].params,[7,"42","harassment","Please review"]);
  });
});
test("report abuse throttling blocks the eleventh report in the rolling hour",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT id FROM users/.test(sql))return {rows:[{id:9}]};
    if(/INSERT INTO social_action_limits/.test(sql))return {rows:[{action_count:11}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/reports",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({resourceType:"user",resourceId:"9",reason:"spam"})});
    assert.equal(r.status,429);
    assert.equal(statements.filter(x=>/INSERT INTO social_reports/.test(x.sql)).length,0);
    assert.match(statements[1].sql,/INTERVAL '1 hour'/);
  });
});
test("block list is private to the authenticated account and unblock is scoped",async()=>{
  let sql="",params=[];
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{blocked_id:"9"}]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/blocks");
    assert.equal(r.status,200);
    assert.match(sql,/b\.blocker_id=\$1/);
    r=await fetch(base+"/api/social/blocks/9",{method:"DELETE"});
    assert.equal(r.status,200);
    assert.match(sql,/blocker_id=\$1 AND blocked_id=\$2/);
    assert.deepEqual(params,[7,"9"]);
  });
});


test("community event creation validates dates and persists bounded event fields",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});return {rows:[{id:"41",creator_id:7,title:"Community meetup"}]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/community-events",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:"Meetup",startsAt:"2026-12-22T10:00:00Z",endsAt:"2026-12-22T09:00:00Z"})});
    assert.equal(r.status,400);
    assert.equal(calls.length,0);
    r=await fetch(base+"/api/social/community-events",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:" Community meetup ",description:"Talk and connect",location:"Kigali",startsAt:"2026-12-22T10:00:00Z",endsAt:"2026-12-22T12:00:00Z",visibility:"friends"})});
    assert.equal(r.status,201);
    assert.equal((await r.json()).event.id,"41");
    assert.match(calls[0].sql,/INSERT INTO social_events/);
    assert.deepEqual(calls[0].params.slice(0,4),[7,"Community meetup","Talk and connect","Kigali"]);
  });
});

test("community event listing applies audience, block and RSVP summary filters",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/community-events?limit=100");
    assert.equal(r.status,200);
    assert.match(sql,/social_event_rsvps/);
    assert.match(sql,/social_blocks/);
    assert.match(sql,/social_follows/);
    assert.equal(params[0],7);
    assert.equal(params[2],50);
  });
});

test("event RSVP only accepts supported responses and verifies event visibility",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/SELECT e\.id(?:,e\.creator_id)? FROM social_events/.test(sql))return {rows:[{id:"41",creator_id:9}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/community-events/41/rsvp",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({response:"maybe"})});
    assert.equal(r.status,400);
    assert.equal(calls.length,0);
    r=await fetch(base+"/api/social/community-events/41/rsvp",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({response:"going"})});
    assert.equal(r.status,200);
    assert.match(calls[0].sql,/social_blocks/);
    assert.match(calls[1].sql,/ON CONFLICT\(event_id,user_id\)/);
  });
});


test("event RSVP changes notify the event creator without duplicate notifications",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/SELECT e\.id,e\.creator_id FROM social_events/.test(sql))return {rows:[{id:"41",creator_id:9}]};
    if(/INSERT INTO social_event_rsvps/.test(sql))return {rows:[{response:"going"}],rowCount:1};
    if(/INSERT INTO social_notifications/.test(sql))return {rows:[],rowCount:1};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/community-events/41/rsvp",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({response:"going"})});
    assert.equal(r.status,200);
    const notification=calls.find(x=>/INSERT INTO social_notifications/.test(x.sql));
    assert.ok(notification);
    assert.deepEqual(notification.params.slice(0,3),[9,7,"event_rsvp"]);
    assert.equal(notification.params[6],"41");
  });
});


test("sent friend requests are private to the sender and can only be cancelled by that sender",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/SELECT r\.id,r\.sender_id,r\.recipient_id,r\.status,r\.created_at/.test(sql))return {rows:[{id:"91",sender_id:7,recipient_id:12,recipient_name:"Friend",status:"pending"}]};
    if(/UPDATE social_friend_requests SET status='cancelled'/.test(sql))return {rows:[{id:"91"}],rowCount:1};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const list=await fetch(base+"/api/social/friend-requests/sent");
    assert.equal(list.status,200);
    const data=await list.json();
    assert.equal(data.requests.length,1);
    assert.equal(data.requests[0].recipient_name,"Friend");
    assert.deepEqual(calls[0].params,[7]);
    const cancel=await fetch(base+"/api/social/friend-requests/91",{method:"DELETE"});
    assert.equal(cancel.status,200);
    assert.deepEqual(calls[1].params,["91",7]);
    assert.match(calls[1].sql,/sender_id=\$2 AND status='pending'/);
  });
});

test("sent friend request cancellation rejects malformed IDs without database access",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/friend-requests/not-an-id",{method:"DELETE"});
    assert.equal(response.status,400);
    assert.equal(called,false);
  });
});

test("notification inbox is scoped to the authenticated user and returns unread count",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/COUNT\(\*\)::int AS unread_count/.test(sql))return {rows:[{unread_count:3}]};
    if(/FROM social_notifications/.test(sql))return {rows:[{id:"12",recipient_id:7,type:"friend_request",title:"New friend request",is_read:false}]};
    throw new Error("Unexpected query: "+sql);
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/notifications?limit=500");
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.unread_count,3);
    assert.equal(data.notifications.length,1);
    assert.equal(data.limit,50);
    assert.deepEqual(calls[0].params,[7,false,null,false,"","",51]);
    assert.deepEqual(calls[1].params,[7]);
  });
});



test("notification inbox supports unread-only filtering and cursor pagination",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/COUNT\(\*\)::int AS unread_count/.test(sql))return {rows:[{unread_count:2}]};
    if(/FROM social_notifications/.test(sql))return {rows:[{id:"8",type:"comment",title:"Comment",is_read:false},{id:"7",type:"reaction",title:"Reaction",is_read:false}]};
    throw new Error("Unexpected query: "+sql);
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/notifications?limit=1&before=9&unreadOnly=1");
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.unread_count,2);
    assert.equal(data.notifications.length,1);
    assert.equal(data.has_more,true);
    assert.equal(String(data.next_before),"8");
    assert.match(calls[0].sql,/is_read=FALSE/);
    assert.deepEqual(calls[0].params,[7,false,9,true,"","",2]);
  });
});

test("notification read endpoint only updates the current user's notifications",async()=>{
  let sql,params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"12"}],rowCount:1};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/notifications/read",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({notificationId:"12"})});
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.updated_count,1);
    assert.match(sql,/recipient_id=\$1 AND id=\$2/);
    assert.deepEqual(params,[7,"12",true]);
  });
});

test("notification read endpoint rejects invalid IDs",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/notifications/read",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({notificationId:"not-an-id"})});
    assert.equal(r.status,400);
    assert.equal(called,false);
  });
});


test("group invite creation is restricted to admins and stores only a token hash",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/SELECT 1 FROM social_conversations c JOIN social_conversation_members/.test(sql))return {rows:[{ok:1}]};
    if(/INSERT INTO social_group_invites/.test(sql))return {rows:[{id:"5",expires_at:"2026-12-28T00:00:00Z",max_uses:10}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/conversations/42/invites",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({ttlHours:168,maxUses:10})});
    assert.equal(r.status,201);
    const data=await r.json();
    assert.equal(data.success,true);
    assert.match(data.invite.token,/^[A-Za-z0-9_-]{40,60}$/);
    assert.doesNotMatch(calls[1].sql,/token\s*\)/i);
    assert.equal(calls[1].params[1].length,64);
    assert.notEqual(calls[1].params[1],data.invite.token);
    r=await fetch(base+"/api/social/conversations/42/invites",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({ttlHours:721})});
    assert.equal(r.status,400);
  });
});

test("group invite join validates token, membership, blocks and member capacity",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/SELECT i\.id,i\.conversation_id FROM social_group_invites/.test(sql))return {rows:[{id:"5",conversation_id:"42"}]};
    if(/SELECT 1 FROM social_conversation_members WHERE conversation_id=\$1 AND user_id=\$2/.test(sql))return {rows:[]};
    if(/SELECT 1 FROM social_conversations c WHERE c\.id=\$1/.test(sql))return {rows:[{ok:1}]};
    if(/SELECT 1 FROM social_blocks/.test(sql))return {rows:[]};
    if(/INSERT INTO social_conversation_members/.test(sql))return {rows:[{conversation_id:"42",user_id:7,role:"member"}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/group-invites/not-valid/join",{method:"POST"});
    assert.equal(r.status,400);
    const token="A".repeat(43);
    r=await fetch(base+"/api/social/group-invites/"+token+"/join",{method:"POST"});
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.conversationId,"42");
    assert.match(calls[0].sql,/token_hash/);
    assert.match(calls[0].sql,/use_count<i\.max_uses/);
    assert.match(calls[3].sql,/social_blocks/);
    assert.match(calls[4].sql,/INSERT INTO social_conversation_members/);
    assert.match(calls[5].sql,/use_count=use_count\+1/);
  });
});

test("group invite management requires owner or admin and revoke is scoped",async()=>{
  let sql="",params=[];
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"8"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/42/invites/8",{method:"DELETE"});
    assert.equal(r.status,200);
    assert.match(sql,/i\.conversation_id=\$2/);
    assert.match(sql,/m\.role IN \('owner','admin'\)/);
    assert.deepEqual(params,["8","42",7]);
  });
});


test("group polls validate options and create a member-only poll",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});
    if(/SELECT c\.is_group/.test(sql))return {rows:[{is_group:true}]};
    if(/WITH created AS/.test(sql))return {rows:[{id:"91",question:"Best time?",options:[{id:"1",label:"Morning"},{id:"2",label:"Evening"}]}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/conversations/12/polls",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({question:"?",options:["A","B"]})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/conversations/12/polls",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({question:"Best time?",options:["Morning","Evening"],multipleChoice:false})});
    assert.equal(r.status,201);
    const data=await r.json();assert.equal(data.poll.id,"91");
    assert.match(calls[1].sql,/jsonb_to_recordset/);
    assert.deepEqual(calls[1].params.slice(0,4),["12",7,"Best time?",false]);
  });
});

test("group poll creation rejects direct conversations and non-members",async()=>{
  let mode="direct";
  const pool={query:async(sql)=>{if(/SELECT c\.is_group/.test(sql))return {rows:mode==="missing"?[]:[{is_group:false}]};throw new Error("Unexpected query");}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/conversations/12/polls",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({question:"Best time?",options:["Morning","Evening"]})});
    assert.equal(r.status,400);
    mode="missing";
    r=await fetch(base+"/api/social/conversations/12/polls",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({question:"Best time?",options:["Morning","Evening"]})});
    assert.equal(r.status,404);
  });
});

test("poll voting rejects malformed selections before database access",async()=>{
  let called=false;const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/polls/9/vote",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({optionIds:[1,1]})});
    assert.equal(r.status,400);assert.equal(called,false);
  });
});

test("poll close is restricted to the creator or group owner/admin",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/polls/9/close",{method:"POST"});
    assert.equal(r.status,404);
    assert.match(sql,/m\.role IN \('owner','admin'\)/);
    assert.deepEqual(params,["9",7]);
  });
});


test("saved post endpoint verifies visibility and stores only for current user",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});if(/SELECT p\.id FROM social_posts/.test(sql))return {rows:[{id:"12"}]};return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/posts/12/save",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({saved:true})});
    assert.equal(r.status,200);assert.deepEqual(await r.json(),{success:true,saved:true});
    assert.match(calls[1].sql,/INSERT INTO social_saved_posts/);assert.deepEqual(calls[1].params,[7,"12"]);
    r=await fetch(base+"/api/social/posts/12/save",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({saved:false})});
    assert.equal(r.status,200);assert.match(calls[3].sql,/DELETE FROM social_saved_posts/);
  });
});

test("saved posts endpoint is scoped to the authenticated account and hides blocked or private posts",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/saved-posts?limit=10");
    assert.equal(r.status,200);assert.match(sql,/saved\.user_id=\$1/);assert.match(sql,/social_blocks/);assert.deepEqual(params,[7,null,10]);
  });
});

test("saving a post rejects inaccessible posts",async()=>{
  const pool={query:async()=>({rows:[]})};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/posts/999/save",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({saved:true})});
    assert.equal(r.status,404);
  });
});

test("story reactions enforce story visibility and support setting and removing a reaction",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT s.id,s.author_id FROM social_stories/.test(sql))return {rows:[{id:"41",author_id:8}]};
    if(/INSERT INTO social_story_reactions/.test(sql))return {rows:[{reaction:params[2]}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/stories/41/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"love"})});
    assert.equal(r.status,200);assert.equal((await r.json()).reaction,"love");
    r=await fetch(base+"/api/social/stories/41/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"none"})});
    assert.equal(r.status,200);assert.equal((await r.json()).reaction,null);
    assert.match(statements[0].sql,/expires_at>NOW\(\)/);assert.match(statements[0].sql,/social_blocks/);
    assert.match(statements[1].sql,/INSERT INTO social_story_reactions/);
    assert.match(statements[3].sql,/DELETE FROM social_story_reactions/);
  });
});
test("story reactions reject invalid values before database access",async()=>{
  let called=false;const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/stories/41/reaction",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({reaction:"fire"})});
    assert.equal(r.status,400);assert.equal(called,false);
  });
});

test("short video feed returns only visible video posts and excludes blocked authors",async()=>{
  let sql="",params=[];
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"17",media:[{mimeType:"video/mp4",url:"/api/social/media/3/content"}]}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/short-videos?limit=8");
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.videos.length,1);
    assert.match(sql,/jsonb_array_elements\(p\.media\)/);
    assert.match(sql,/mimeType.*video\/%/);
    assert.match(sql,/social_follows/);
    assert.match(sql,/social_blocks/);
    assert.deepEqual(params,[7,null,8]);
  });
});

test("short video feed rejects invalid cursors by safely starting from newest",async()=>{
  let params=[];
  const pool={query:async(_q,p)=>{params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/short-videos?beforeId=not-an-id");
    assert.equal(r.status,200);
    assert.equal(params[1],null);
  });
});

test("video playlists are private by default and list only owned or public playlists",async()=>{
  let sql="",params=[];
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/video-playlists");
    assert.equal(r.status,200);assert.match(sql,/p\.owner_id=\$1 OR p\.visibility='public'/);assert.deepEqual(params,[7]);
  });
});

test("video playlist creation validates input before inserting",async()=>{
  let called=false,params=[];
  const pool={query:async(_q,p)=>{called=true;params=p;return {rows:[{id:"5",name:"Study clips",visibility:"private"}]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/video-playlists",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"x"})});
    assert.equal(r.status,400);assert.equal(called,false);
    r=await fetch(base+"/api/social/video-playlists",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"Study clips"})});
    assert.equal(r.status,201);assert.deepEqual(params,[7,"Study clips","","private"]);
  });
});

test("video playlist items require playlist ownership and an accessible video post",async()=>{
  let sqls=[],paramsByQuery=[];
  const pool={query:async(q,p)=>{sqls.push(q);paramsByQuery.push(p);return {rows:[{playlist_id:"5",post_id:"17",added_by:7}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/video-playlists/5/items",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({postId:"17"})});
    assert.equal(r.status,201);assert.match(sqls[0],/pl\.owner_id=\$3/);assert.match(sqls[0],/jsonb_array_elements\(p\.media\)/);assert.match(sqls[0],/social_blocks/);assert.deepEqual(paramsByQuery[0],["5","17",7]);
  });
});

test("video playlist removal is restricted to its owner",async()=>{
  let sqls=[],paramsByQuery=[];
  const pool={query:async(q,p)=>{sqls.push(q);paramsByQuery.push(p);return {rows:[{post_id:"17"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/video-playlists/5/items/17",{method:"DELETE"});
    assert.equal(r.status,200);assert.match(sqls[0],/pl\.owner_id=\$3/);assert.deepEqual(paramsByQuery[0],["5","17",7]);
  });
});

test("company creation validates fields and inserts an owner-bound company",async()=>{
  let params=[];
  const pool={query:async(_q,p)=>{params=p;return {rows:[{id:"3",owner_id:7,name:"IRHCF Labs"}]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/companies",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"x"})});
    assert.equal(r.status,400);
    r=await fetch(base+"/api/social/companies",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"IRHCF Labs",website:"https://example.org",location:"Rwanda"})});
    assert.equal(r.status,201);assert.deepEqual(params,[7,"IRHCF Labs","","https://example.org","Rwanda"]);
  });
});

test("job discovery returns only open jobs with parameterized search",async()=>{
  let sql="",params=[];
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/jobs?q=developer&location=Kigali");
    assert.equal(r.status,200);assert.match(sql,/j\.status='open'/);assert.match(sql,/ILIKE/);assert.deepEqual(params,["developer","Kigali"]);
  });
});

test("only company owners can publish jobs and job applications are unique per user",async()=>{
  let sql="",params=[];
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"8",company_id:"3",title:"Engineer"}]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/companies/3/jobs",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:"Engineer",description:"Build and maintain reliable software systems.",employmentType:"full-time"})});
    assert.equal(r.status,201);assert.match(sql,/c\.owner_id=\$2/);assert.deepEqual(params,["3",7,"Engineer","Build and maintain reliable software systems.","","full-time"]);
    r=await fetch(base+"/api/social/jobs/8/applications",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({coverNote:"I am interested."})});
    assert.equal(r.status,201);assert.match(sql,/ON CONFLICT\(job_id,applicant_id\) DO NOTHING/);assert.deepEqual(params,["8",7,"I am interested."]);
  });
});

test("short-video watch progress is stored only for accessible videos",async()=>{
  let sql="",params=[];
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{post_id:"17",watched_seconds:20,duration_seconds:30,completed:false}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/short-videos/17/watch",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({watchedSeconds:20,durationSeconds:30})});
    assert.equal(r.status,200);assert.match(sql,/jsonb_array_elements\(p\.media\)/);assert.match(sql,/social_blocks/);assert.match(sql,/social_follows/);assert.match(sql,/ON CONFLICT\(user_id,post_id\)/);assert.deepEqual(params,[7,"17",20,30]);
  });
});

test("short-video watch progress rejects invalid seconds before database access",async()=>{
  let called=false;const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/short-videos/17/watch",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({watchedSeconds:-1,durationSeconds:30})});
    assert.equal(r.status,400);assert.equal(called,false);
  });
});

test("watch history is private to the authenticated viewer and filters inaccessible videos",async()=>{
  let sql="",params=[];
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/short-videos/watch-history?limit=12");
    assert.equal(r.status,200);assert.match(sql,/h\.user_id=\$1/);assert.match(sql,/social_blocks/);assert.match(sql,/social_follows/);assert.deepEqual(params,[7,12]);
  });
});


test("call ICE configuration returns a short-lived TURN REST credential only when configured",async()=>{
  const previousUrls=process.env.IRHCF_TURN_URLS,previousSecret=process.env.IRHCF_TURN_SHARED_SECRET;
  process.env.IRHCF_TURN_URLS="turn:turn.example.org:3478?transport=udp,turns:turn.example.org:5349";
  process.env.IRHCF_TURN_SHARED_SECRET="test-turn-shared-secret";
  try{
    await withServer(appFor({query:async()=>({rows:[]})}),async base=>{
      const response=await fetch(base+"/api/social/calls/ice-servers");
      assert.equal(response.status,200);
      const data=await response.json();
      assert.equal(data.turnConfigured,true);
      assert.equal(data.iceServers.length,2);
      assert.deepEqual(data.iceServers[1].urls,["turn:turn.example.org:3478?transport=udp","turns:turn.example.org:5349"]);
      assert.match(data.iceServers[1].username,/^\d+:7$/);
      assert.ok(data.iceServers[1].credential.length>20);
      assert.equal(JSON.stringify(data).includes("test-turn-shared-secret"),false);
    });
  }finally{
    if(previousUrls===undefined)delete process.env.IRHCF_TURN_URLS;else process.env.IRHCF_TURN_URLS=previousUrls;
    if(previousSecret===undefined)delete process.env.IRHCF_TURN_SHARED_SECRET;else process.env.IRHCF_TURN_SHARED_SECRET=previousSecret;
  }
});

test("call ICE configuration falls back to STUN when TURN credentials are absent",async()=>{
  const previousUrls=process.env.IRHCF_TURN_URLS,previousSecret=process.env.IRHCF_TURN_SHARED_SECRET;
  delete process.env.IRHCF_TURN_URLS;delete process.env.IRHCF_TURN_SHARED_SECRET;
  try{
    await withServer(appFor({query:async()=>({rows:[]})}),async base=>{
      const response=await fetch(base+"/api/social/calls/ice-servers");
      const data=await response.json();
      assert.equal(data.turnConfigured,false);
      assert.deepEqual(data.iceServers,[{urls:"stun:stun.l.google.com:19302"}]);
    });
  }finally{
    if(previousUrls!==undefined)process.env.IRHCF_TURN_URLS=previousUrls;
    if(previousSecret!==undefined)process.env.IRHCF_TURN_SHARED_SECRET=previousSecret;
  }
});


test("story views record only eligible non-owner viewers and remain unique per viewer",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT s\.id,s\.author_id FROM social_stories/.test(sql))return {rows:[{id:"41",author_id:8}]};
    return {rows:[]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/stories/41/view",{method:"POST"});
    assert.equal(r.status,200);
    assert.equal((await r.json()).viewed,true);
    assert.match(statements[0].sql,/expires_at>NOW\(\)/);
    assert.match(statements[0].sql,/social_follows/);
    assert.match(statements[0].sql,/social_blocks/);
    assert.match(statements[1].sql,/ON CONFLICT\(story_id,viewer_id\) DO UPDATE/);
    assert.deepEqual(statements[1].params,["41",7]);
  });
});

test("story owners cannot inflate their own story view count",async()=>{
  let insertCalled=false;
  const pool={query:async(sql)=>{if(/SELECT s\.id,s\.author_id FROM social_stories/.test(sql))return {rows:[{id:"41",author_id:7}]};if(/INSERT INTO social_story_views/.test(sql))insertCalled=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/stories/41/view",{method:"POST"});
    assert.equal(r.status,200);
    assert.equal((await r.json()).ownStory,true);
    assert.equal(insertCalled,false);
  });
});

test("only the story owner can retrieve story viewers",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{
    statements.push({sql,params});
    if(/SELECT id FROM social_stories/.test(sql))return {rows:[{id:"41"}]};
    return {rows:[{viewer_id:9,viewer_name:"Viewer",viewed_at:"2026-12-21T10:00:00Z"}]};
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/stories/41/views");
    assert.equal(r.status,200);
    assert.equal((await r.json()).viewers.length,1);
    assert.match(statements[0].sql,/author_id=\$2/);
    assert.match(statements[1].sql,/social_story_views/);
    assert.deepEqual(statements[0].params,["41",7]);
  });
});

test("non-owners cannot retrieve private story viewer lists",async()=>{
  const pool={query:async()=>({rows:[]})};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/stories/41/views");
    assert.equal(r.status,404);
  });
});


test("channel post authors can edit their own post without editing another member's post",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{statements.push({sql,params});return {rows:[{id:"99",body:"Edited",edited_at:"now"}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({body:"Edited"})});
    assert.equal(r.status,200);
    assert.match(statements[0].sql,/author_id=\$3/);
    assert.match(statements[0].sql,/edited_at=NOW\(\)/);
    assert.deepEqual(statements[0].params,["99","70",7,"Edited"]);
  });
});

test("channel post editing rejects blank content before database access",async()=>{
  let called=false;const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({body:" "})});
    assert.equal(r.status,400);assert.equal(called,false);
  });
});

test("only channel owners and moderators can pin or unpin posts",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{statements.push({sql,params});if(/SELECT 1 FROM social_channel_members/.test(sql))return {rows:[{ok:1}]};return {rows:[{id:"99",is_pinned:true}]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99/pin",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({pinned:true})});
    assert.equal(r.status,200);
    assert.match(statements[0].sql,/role IN \('owner','moderator'\)/);
    assert.match(statements[1].sql,/is_pinned=\$3/);
    assert.deepEqual(statements[1].params,["99","70",true,7]);
  });
});

test("ordinary channel members cannot pin posts",async()=>{
  let calls=0;const pool={query:async()=>{calls++;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts/99/pin",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({pinned:true})});
    assert.equal(r.status,403);assert.equal(calls,1);
  });
});

test("channel post listing sorts pinned posts first",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{statements.push({sql,params});if(/SELECT 1 FROM social_channels/.test(sql))return {rows:[{ok:1}]};return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/channels/70/posts");
    assert.equal(r.status,200);
    assert.match(statements[1].sql,/ORDER BY p\.is_pinned DESC,p\.pinned_at DESC NULLS LAST/);
    assert.match(statements[1].sql,/p\.is_pinned/);
  });
});


test("video comments are readable only for posts visible to the authenticated viewer",async()=>{
  const statements=[];
  const pool={query:async(sql,params)=>{statements.push({sql,params});if(/SELECT p\.id FROM social_posts p/.test(sql))return {rows:[{id:"17"}]};return {rows:[{id:"91",post_id:"17",author_id:8,body:"Great clip",author_name:"Creator"}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/posts/17/comments?limit=10");
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.comments[0].author_name,"Creator");
    assert.match(statements[0].sql,/social_blocks/);
    assert.match(statements[0].sql,/social_follows/);
    assert.match(statements[1].sql,/social_post_comments/);
    assert.match(statements[1].sql,/social_blocks/);
    assert.deepEqual(statements[0].params,["17",7]);
    assert.deepEqual(statements[1].params,["17",null,10,7]);
  });
});

test("video comment listing hides inaccessible or blocked posts",async()=>{
  let calls=0,sql="";
  const pool={query:async(q)=>{calls++;sql=q;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/posts/17/comments");
    assert.equal(response.status,404);
    assert.equal(calls,1);
    assert.match(sql,/social_blocks/);
  });
});

test("video comment listing rejects malformed post IDs before database access",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/posts/not-an-id/comments");
    assert.equal(response.status,400);
    assert.equal(called,false);
  });
});


test("creator channel subscription is persisted and public-channel scoped",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{channel_id:"70",user_id:7}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/channels/70/subscribe",{method:"POST"});
    assert.equal(response.status,201);
    assert.match(sql,/INSERT INTO social_channel_subscriptions/);
    assert.match(sql,/visibility='public'/);
    assert.deepEqual(params,["70",7]);
    assert.equal((await response.json()).subscribed,true);
  });
});

test("creator channel unsubscribe cannot remove the owner's subscription",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/channels/70/subscribe",{method:"DELETE"});
    assert.equal(response.status,404);
    assert.match(sql,/owner_id<>\$2/);
    assert.deepEqual(params,["70",7]);
  });
});

test("live session creation requires a channel owner or moderator",async()=>{
  const statements=[];
  const pool={query:async(q,p)=>{statements.push({sql:q,params:p});if(/SELECT 1 FROM social_channel_members/.test(q))return {rows:[{ok:1}]};return {rows:[{id:"81",channel_id:"70",host_id:7,title:"Creator live",status:"scheduled"}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/channels/70/live-sessions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:"Creator live"})});
    assert.equal(response.status,201);
    assert.match(statements[0].sql,/role IN \('owner','moderator'\)/);
    assert.match(statements[1].sql,/INSERT INTO social_live_sessions/);
    assert.equal((await response.json()).videoTransportReady,true);
  });
});

test("live session start is restricted to its host and scheduled state",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"81",status:"live"}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/live-sessions/81/start",{method:"POST"});
    assert.equal(response.status,200);
    assert.match(sql,/host_id=\$2 AND status='scheduled'/);
    assert.deepEqual(params,["81",7]);
    assert.equal((await response.json()).videoTransportReady,true);
  });
});

test("live session join only records presence for an active public session",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{session_id:"81",user_id:7}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/live-sessions/81/join",{method:"POST"});
    assert.equal(response.status,200);
    assert.match(sql,/live\.status='live'/);
    assert.match(sql,/social_blocks/);
    assert.match(sql,/ON CONFLICT\(session_id,user_id\) DO UPDATE SET last_seen_at=NOW\(\)/);
    assert.deepEqual(params,["81",7]);
  });
});

test("live chat requires fresh viewer presence and an active session",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"9",session_id:"81",body:"Hello"}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/live-sessions/81/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"Hello"})});
    assert.equal(response.status,201);
    assert.match(sql,/live\.status='live'/);
    assert.match(sql,/last_seen_at>NOW\(\)-INTERVAL '90 seconds'/);
    assert.match(sql,/social_blocks/);
    assert.deepEqual(params,["81",7,"Hello"]);
  });
});

test("live session list reports direct WebRTC and discloses missing TURN relay",async()=>{
  const pool={query:async()=>({rows:[]})};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/live-sessions");
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.transport.available,true);
    assert.equal(data.transport.mode,"browser-webrtc-p2p");
    assert.equal(data.transport.turnRelayConfigured,false);
    assert.match(data.transport.reason,/no TURN relay or SFU is configured/);
  });
});

test("live room presence heartbeat refreshes only active public session viewers",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{session_id:"81",user_id:7}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/live-sessions/81/presence",{method:"POST"});
    assert.equal(response.status,200);
    assert.match(sql,/live\.status='live'/);
    assert.match(sql,/NOT EXISTS\(SELECT 1 FROM social_blocks/,"Presence heartbeats must reject host/viewer block relationships.");
    assert.match(sql,/ON CONFLICT\(session_id,user_id\) DO UPDATE SET last_seen_at=NOW\(\)/);
    assert.deepEqual(params,["81",7]);
  });
});

test("creator channel directory includes subscriber count and viewer follow state",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"70",subscriber_count:12,subscribed_by_me:true}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/channels");
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.channels[0].subscriber_count,12);
    assert.equal(data.channels[0].subscribed_by_me,true);
    assert.match(sql,/social_channel_subscriptions/);
    assert.match(sql,/subscribed_by_me/);
    assert.deepEqual(params,[7,""]);
  });
});

test("live room chat history is protected by channel visibility and block state",async()=>{
  const calls=[];
  const pool={query:async(q,p)=>{calls.push({sql:q,params:p});if(/SELECT 1 FROM social_live_sessions/.test(q))return {rows:[{ok:1}]};return {rows:[{id:"9",body:"Hello",author_name:"Viewer"}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/live-sessions/81/messages?limit=10");
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.messages[0].author_name,"Viewer");
    assert.match(calls[0].sql,/social_blocks/);
    assert.deepEqual(calls[0].params,["81",7]);
    assert.deepEqual(calls[1].params,["81",null,10]);
  });
});


test("live WebRTC signaling is restricted to active unblocked room participants",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});if(/SELECT live\.host_id/.test(sql))return {rows:[{host_id:7}]};return {rows:[{id:"91",created_at:"now"}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/live-sessions/81/signals",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({recipientId:8,signalType:"offer",payload:{type:"offer",sdp:"v=0"}})});
    assert.equal(response.status,201);
    assert.match(calls[0].sql,/social_live_session_viewers/);
    assert.match(calls[0].sql,/social_blocks/);
    assert.deepEqual(calls[1].params,["81",7,8,"offer",JSON.stringify({type:"offer",sdp:"v=0"})]);
  });
});

test("live WebRTC viewers cannot send host offers and signal payloads are size limited",async()=>{
  let inserts=0;
  const pool={query:async(sql)=>{if(/SELECT live\.host_id/.test(sql))return {rows:[{host_id:9}]};inserts++;return {rows:[{id:"1"}]};}};
  await withServer(appFor(pool),async base=>{
    let response=await fetch(base+"/api/social/live-sessions/81/signals",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({recipientId:9,signalType:"offer",payload:{type:"offer"}})});
    assert.equal(response.status,403);
    response=await fetch(base+"/api/social/live-sessions/81/signals",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({recipientId:9,signalType:"ice",payload:{candidate:"x".repeat(17000)}})});
    assert.equal(response.status,413);
    assert.equal(inserts,0);
  });
});

test("live WebRTC signal polling returns only signals addressed to the authenticated participant",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});if(/SELECT live\.host_id/.test(sql))return {rows:[{host_id:7}]};return {rows:[{id:"92",sender_id:8,signal_type:"answer",payload:{type:"answer"}}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/live-sessions/81/signals?afterId=4");
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.signals[0].signal_type,"answer");
    assert.match(calls[1].sql,/recipient_id=\$2/);
    assert.deepEqual(calls[1].params,["81",7,4]);
  });
});


test("only the live host can list active unblocked viewers for WebRTC offers",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});if(/SELECT host_id FROM social_live_sessions/.test(sql))return {rows:[{host_id:7}]};return {rows:[{user_id:8,display_name:"Viewer"}]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/live-sessions/81/participants");
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.participants[0].user_id,8);
    assert.match(calls[1].sql,/social_blocks/);
    assert.deepEqual(calls[1].params,["81",7]);
  });
});


test("video reports validate reasons and create one privacy-scoped report per user",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});return {rows:[{id:"55",post_id:"9",reason:"spam",status:"open"}]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/short-videos/9/report",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({reason:"invalid"})});
    assert.equal(r.status,400); assert.equal(calls.length,0);
    r=await fetch(base+"/api/social/short-videos/9/report",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({reason:"spam",details:"Repeated deceptive links"})});
    assert.equal(r.status,201); assert.equal((await r.json()).report.id,"55");
    assert.match(calls[0].sql,/INSERT INTO social_video_reports/);
    assert.match(calls[0].sql,/jsonb_array_elements\(p\.media\)/);
    assert.match(calls[0].sql,/social_blocks/);
    assert.match(calls[0].sql,/ON CONFLICT\(post_id,reporter_id\)/);
    assert.deepEqual(calls[0].params,["9",7,"spam","Repeated deceptive links"]);
  });
});


test("creator analytics only aggregates the authenticated creator's video posts",async()=>{
  let sql="",params;
  const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[
    {id:"41",body:"My clip",views:4,watch_seconds:120,likes:3,comments:2,average_completion_percent:75}
  ]};}};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/short-videos/creator-analytics");
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.summary.video_count,1);
    assert.equal(data.summary.total_views,4);
    assert.equal(data.summary.total_watch_seconds,120);
    assert.equal(data.summary.total_likes,3);
    assert.equal(data.summary.total_comments,2);
    assert.equal(data.summary.average_completion_percent,75);
    assert.equal(data.videos[0].body,"My clip");
    assert.match(sql,/WHERE p\.author_id=\$1/);
    assert.match(sql,/social_video_watch_history/);
    assert.match(sql,/jsonb_array_elements\(p\.media\)/);
    assert.deepEqual(params,[7]);
  });
});

test("creator analytics returns an empty summary when the creator has no videos",async()=>{
  const pool={query:async()=>({rows:[]})};
  await withServer(appFor(pool),async base=>{
    const response=await fetch(base+"/api/social/short-videos/creator-analytics");
    assert.equal(response.status,200);
    const data=await response.json();
    assert.deepEqual(data.summary,{video_count:0,total_views:0,total_watch_seconds:0,total_likes:0,total_comments:0,average_completion_percent:0});
    assert.deepEqual(data.videos,[]);
  });
});


test("Watch video moderation queue is denied to ordinary users",async()=>{
  const previous=process.env.SOCIAL_MODERATOR_USER_IDS;
  process.env.SOCIAL_MODERATOR_USER_IDS="99";
  try{
    let called=false;
    await withServer(appFor({query:async()=>{called=true;return {rows:[]};}}),async base=>{
      const response=await fetch(base+"/api/social/moderation/video-reports");
      assert.equal(response.status,403);
      assert.equal(called,false);
    });
  }finally{if(previous===undefined)delete process.env.SOCIAL_MODERATOR_USER_IDS;else process.env.SOCIAL_MODERATOR_USER_IDS=previous;}
});

test("Watch video moderation queue is filtered and bounded for moderators",async()=>{
  const previous=process.env.SOCIAL_MODERATOR_USER_IDS;
  process.env.SOCIAL_MODERATOR_USER_IDS="7";
  try{
    let sql="",params;
    const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"55",post_id:"9",reason:"spam",status:"open",report_count:2}]};}};
    await withServer(appFor(pool),async base=>{
      const response=await fetch(base+"/api/social/moderation/video-reports?status=open&limit=500");
      assert.equal(response.status,200);
      const data=await response.json();
      assert.equal(data.reports[0].report_count,2);
      assert.match(sql,/social_video_reports/);
      assert.match(sql,/creator_name/);
      assert.deepEqual(params,["open",100]);
    });
  }finally{if(previous===undefined)delete process.env.SOCIAL_MODERATOR_USER_IDS;else process.env.SOCIAL_MODERATOR_USER_IDS=previous;}
});

test("Watch video moderation decisions require valid status and update only open reports",async()=>{
  const previous=process.env.SOCIAL_MODERATOR_USER_IDS;
  process.env.SOCIAL_MODERATOR_USER_IDS="7";
  try{
    let sql="",params;
    const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"55",post_id:"9",status:"resolved",reviewed_by:7}]};}};
    await withServer(appFor(pool),async base=>{
      let response=await fetch(base+"/api/social/moderation/video-reports/55",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"invalid"})});
      assert.equal(response.status,400);
      response=await fetch(base+"/api/social/moderation/video-reports/55",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"resolved",moderatorNote:"Reviewed"})});
      assert.equal(response.status,200);
      assert.match(sql,/status IN \('open','reviewing'\)/);
      assert.deepEqual(params,["55","resolved","Reviewed",7]);
    });
  }finally{if(previous===undefined)delete process.env.SOCIAL_MODERATOR_USER_IDS;else process.env.SOCIAL_MODERATOR_USER_IDS=previous;}
});

test("notifications support private filtered inbox, archive, restore and soft delete",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});if(/COUNT\(\*\)::int AS unread_count/.test(sql))return {rows:[{unread_count:3}]};if(/COUNT\(\*\)::int AS total_count/.test(sql))return {rows:[{total_count:9}]};if(/UPDATE social_notifications SET archived_at/.test(sql))return {rows:[{id:"12",archived_at:"now"}]};if(/UPDATE social_notifications SET deleted_at/.test(sql))return {rows:[{id:"12"}],rowCount:1};return {rows:[{id:"12",type:"message",title:"Hello",body:"World",is_read:false}]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/notifications?type=message&q=hello&limit=10");
    assert.equal(r.status,200);const data=await r.json();assert.equal(data.unread_count,3);assert.equal(data.total_count,9);
    assert.match(calls[0].sql,/recipient_id=\$1/);assert.match(calls[0].sql,/deleted_at IS NULL/);assert.deepEqual(calls[0].params,[7,false,null,false,"message","hello",11]);
    r=await fetch(base+"/api/social/notifications/12/archive",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({archived:true})});assert.equal(r.status,200);
    r=await fetch(base+"/api/social/notifications/12",{method:"DELETE"});assert.equal(r.status,200);
  });
});
test("notification read state can be toggled only for the authenticated recipient",async()=>{
  let sql,params;const pool={query:async(q,p)=>{sql=q;params=p;return {rows:[{id:"5"}],rowCount:1};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/notifications/read",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({notificationId:"5",isRead:false})});
    assert.equal(r.status,200);assert.match(sql,/recipient_id=\$1 AND id=\$2/);assert.deepEqual(params,[7,"5",false]);
  });
});
test("notification filters reject unknown types and invalid read states",async()=>{
  const pool={query:async()=>({rows:[]})};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/notifications?type=unknown");assert.equal(r.status,400);
    r=await fetch(base+"/api/social/notifications/read",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({isRead:"false"})});assert.equal(r.status,400);
  });
});


test("contact discovery requires consent, bounds input, and does not persist contacts",async()=>{
  let calls=[];
  const pool={query:async(sql,params)=>{calls.push({sql,params});return {rows:[{id:9,display_name:"NCC Friend"}]};}};
  await withServer(appFor(pool),async base=>{
    let r=await fetch(base+"/api/social/contacts/match",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({emails:["friend@example.com"]})});
    assert.equal(r.status,400);
    assert.equal(calls.length,0);
    r=await fetch(base+"/api/social/contacts/match",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({consent:true,emails:Array.from({length:201},(_,i)=>"u"+i+"@example.com")})});
    assert.equal(r.status,400);
    assert.equal(calls.length,0);
    r=await fetch(base+"/api/social/contacts/match",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({consent:true,emails:[" FRIEND@EXAMPLE.COM ","invalid","friend@example.com","self@example.com"]})});
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.retention,"not-stored");
    assert.equal(data.matchedCount,1);
    assert.match(calls[0].sql,/searchable/);
    assert.match(calls[0].sql,/profile_visibility/);
    assert.match(calls[0].sql,/social_blocks/);
    assert.deepEqual(calls[0].params,[7,["friend@example.com","self@example.com"]]);
    assert.equal(calls.length,1);
  });
});

test("contact discovery returns no matches without querying when no valid addresses are supplied",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/contacts/match",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({consent:true,emails:["bad"," "]})});
    assert.equal(r.status,200);
    const data=await r.json();
    assert.deepEqual(data.matches,[]);
    assert.equal(data.retention,"not-stored");
    assert.equal(called,false);
  });
});


test("chat message send enforces atomic per-account rate limit before message writes",async()=>{
  const calls=[];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/INSERT INTO social_action_limits/.test(sql))return {rows:[]};
    throw new Error("Conversation/message query must not run after quota rejection.");
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/42/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"hello"})});
    assert.equal(r.status,429);
    assert.equal(r.headers.get("retry-after"),"60");
    const data=await r.json();
    assert.equal(data.code,"CHAT_RATE_LIMITED");
    assert.equal(calls.length,1);
    assert.match(calls[0].sql,/action_count<30/);
    assert.deepEqual(calls[0].params,[7]);
  });
});


test("chat message idempotency key must be a UUID before database access",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/42/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"hello",clientMessageId:"not-a-uuid"})});
    assert.equal(r.status,400);
    assert.equal(called,false);
  });
});

test("chat message retry with the same client ID returns the original message without creating a duplicate",async()=>{
  const calls=[];
  const original={id:"91",conversation_id:"42",sender_id:7,body:"hello",client_message_id:"550e8400-e29b-41d4-a716-446655440000"};
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/INSERT INTO social_action_limits/.test(sql))return {rows:[{action_count:2}]};
    if(/SELECT 1 FROM social_conversation_members WHERE conversation_id=\$1 AND user_id=\$2/.test(sql))return {rows:[{ok:1}]};
    if(/SELECT 1 FROM social_blocks/.test(sql))return {rows:[]};
    if(/SELECT disappearing_seconds FROM social_conversation_preferences/.test(sql))return {rows:[]};
    if(/INSERT INTO social_messages\(conversation_id,sender_id,body,reply_to_message_id,media,expires_at,client_message_id\)/.test(sql))return {rows:[]};
    if(/SELECT id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,media,expires_at,client_message_id FROM social_messages WHERE sender_id=\$1 AND client_message_id=\$2/.test(sql))return {rows:[original]};
    throw new Error("Unexpected query: "+sql);
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/42/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"hello",clientMessageId:original.client_message_id})});
    assert.equal(r.status,200);
    const data=await r.json();
    assert.equal(data.duplicate,true);
    assert.equal(data.message.id,"91");
    assert.equal(calls.filter(c=>/INSERT INTO social_messages/.test(c.sql)).length,1);
    assert.equal(calls.filter(c=>/UPDATE social_conversations/.test(c.sql)).length,0);
  });
});


test("chat idempotency key cannot be reused for a different conversation or body",async()=>{
  const original={id:"91",conversation_id:"12",sender_id:7,body:"original",client_message_id:"550e8400-e29b-41d4-a716-446655440000"};
  const pool={query:async(sql)=>{
    if(/INSERT INTO social_action_limits/.test(sql))return {rows:[{action_count:2}]};
    if(/SELECT 1 FROM social_conversation_members WHERE conversation_id=\$1 AND user_id=\$2/.test(sql))return {rows:[{ok:1}]};
    if(/SELECT 1 FROM social_blocks/.test(sql))return {rows:[]};
    if(/SELECT disappearing_seconds FROM social_conversation_preferences/.test(sql))return {rows:[]};
    if(/INSERT INTO social_messages\(conversation_id,sender_id,body,reply_to_message_id,media,expires_at,client_message_id\)/.test(sql))return {rows:[]};
    if(/SELECT id,conversation_id,sender_id,body,created_at,edited_at,reply_to_message_id,media,expires_at,client_message_id FROM social_messages WHERE sender_id=\$1 AND client_message_id=\$2/.test(sql))return {rows:[original]};
    throw new Error("Unexpected query: "+sql);
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/42/messages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({body:"different body",clientMessageId:original.client_message_id})});
    assert.equal(r.status,409);
    const data=await r.json();
    assert.equal(data.code,"IDEMPOTENCY_KEY_REUSED");
  });
});


test("offline message sync rejects invalid cursor without database access",async()=>{
  let called=false;
  const pool={query:async()=>{called=true;return {rows:[]};}};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/42/messages/sync?afterId=-1");
    assert.equal(r.status,400);
    assert.equal(called,false);
  });
});

test("offline message sync returns ascending cursor page without advancing read receipts",async()=>{
  const calls=[];
  const rows=[
    {id:"11",conversation_id:"42",sender_id:9,body:"one"},
    {id:"12",conversation_id:"42",sender_id:9,body:"two"},
    {id:"13",conversation_id:"42",sender_id:9,body:"three"}
  ];
  const pool={query:async(sql,params)=>{
    calls.push({sql,params});
    if(/SELECT 1 FROM social_conversation_members WHERE conversation_id=\$1 AND user_id=\$2/.test(sql))return {rows:[{ok:1}]};
    if(/FROM social_messages/.test(sql)&&/id>\$2/.test(sql))return {rows};
    if(/INSERT INTO social_message_deliveries/.test(sql))return {rows:[{message_id:"11"},{message_id:"12"}]};
    throw new Error("Unexpected query: "+sql);
  }};
  await withServer(appFor(pool),async base=>{
    const r=await fetch(base+"/api/social/conversations/42/messages/sync?afterId=10&limit=2");
    assert.equal(r.status,200);
    assert.equal(r.headers.get("cache-control"),"private, no-store");
    const data=await r.json();
    assert.deepEqual(data.messages.map(m=>m.id),["11","12"]);
    assert.equal(data.hasMore,true);
    assert.equal(data.nextAfterId,"12");
    assert.equal(calls.some(c=>/UPDATE social_conversation_members SET last_read_at/.test(c.sql)),false);
    assert.equal(calls.some(c=>/INSERT INTO social_message_deliveries/.test(c.sql)),true);
  });
});
