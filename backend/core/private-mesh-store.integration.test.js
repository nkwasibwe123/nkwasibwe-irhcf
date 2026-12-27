"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {Pool}=require("pg");
const {ensurePrivateMeshSchema,createNodeChallenge,enrollNode,listOwnedNodes,revokeOwnedNode,authorizeEnrolledNode,recordNodeHeartbeat}=require("./private-mesh-store");
const databaseUrl=process.env.DATABASE_URL;
test("PostgreSQL private mesh enrollment is owner-scoped, one-time and revocable",{skip:!databaseUrl},async()=>{
  const pool=new Pool({connectionString:databaseUrl});
  const email="mesh-test-"+crypto.randomUUID()+"@example.invalid";
  let userId;
  try{
    await pool.query("CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
    const user=await pool.query("INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3) RETURNING id",["Mesh test",email,"not-a-login-hash"]);
    userId=user.rows[0].id;
    await ensurePrivateMeshSchema(pool);
    const challenge=await createNodeChallenge(pool,{ownerUserId:userId,nodeLabel:"Owner Android device"});
    const {publicKey,privateKey}=crypto.generateKeyPairSync("ed25519");
    const publicKeyPem=publicKey.export({type:"spki",format:"pem"});
    const signature=crypto.sign(null,Buffer.from(challenge.message),privateKey).toString("base64");
    const enrolled=await enrollNode(pool,{ownerUserId:userId,challengeId:challenge.challengeId,publicKeyPem,signature});
    assert.equal(enrolled.status,"active");
    assert.deepEqual(enrolled.scopes,["health_read"]);
    const listed=await listOwnedNodes(pool,userId);
    assert.equal(listed.length,1);
    assert.equal(listed[0].node_id,enrolled.nodeId);
    assert.equal((await authorizeEnrolledNode(pool,{nodeId:enrolled.nodeId,ownerUserId:userId,scope:"health_read"})).allowed,true);
    assert.equal((await authorizeEnrolledNode(pool,{nodeId:enrolled.nodeId,ownerUserId:userId+1,scope:"health_read"})).code,"NODE_NOT_FOUND");
    assert.equal((await authorizeEnrolledNode(pool,{nodeId:enrolled.nodeId,ownerUserId:userId,scope:"private_sync"})).code,"NODE_SCOPE_NOT_GRANTED");
    const heartbeatNow=Date.now(),heartbeatTimestamp=new Date(heartbeatNow).toISOString(),nonce=crypto.randomBytes(24).toString("base64url");
    const heartbeatMessage=["nkwasibwe-irhcf-mesh-heartbeat","v1",enrolled.nodeId,heartbeatTimestamp,nonce].join(":");
    const heartbeatSignature=crypto.sign(null,Buffer.from(heartbeatMessage),privateKey).toString("base64");
    const heartbeat=await recordNodeHeartbeat(pool,{nodeId:enrolled.nodeId,timestamp:heartbeatTimestamp,nonce,signature:heartbeatSignature,now:heartbeatNow});
    assert.equal(heartbeat.nodeId,enrolled.nodeId);
    assert.ok((await listOwnedNodes(pool,userId))[0].last_seen_at);
    await assert.rejects(()=>recordNodeHeartbeat(pool,{nodeId:enrolled.nodeId,timestamp:heartbeatTimestamp,nonce,signature:heartbeatSignature,now:heartbeatNow}),e=>e.code==="MESH_HEARTBEAT_REPLAY");
    await assert.rejects(()=>enrollNode(pool,{ownerUserId:userId,challengeId:challenge.challengeId,publicKeyPem,signature}),e=>e.code==="MESH_CHALLENGE_ALREADY_USED");
    const revoked=await revokeOwnedNode(pool,{ownerUserId:userId,nodeId:enrolled.nodeId});
    assert.equal(revoked.status,"revoked");
    assert.equal((await authorizeEnrolledNode(pool,{nodeId:enrolled.nodeId,ownerUserId:userId,scope:"health_read"})).code,"NODE_NOT_ACTIVE");
    const nextNonce=crypto.randomBytes(24).toString("base64url");
    const nextMessage=["nkwasibwe-irhcf-mesh-heartbeat","v1",enrolled.nodeId,heartbeatTimestamp,nextNonce].join(":");
    const nextSignature=crypto.sign(null,Buffer.from(nextMessage),privateKey).toString("base64");
    await assert.rejects(()=>recordNodeHeartbeat(pool,{nodeId:enrolled.nodeId,timestamp:heartbeatTimestamp,nonce:nextNonce,signature:nextSignature,now:heartbeatNow}),e=>e.code==="MESH_NODE_NOT_ACTIVE");
  }finally{
    if(userId)await pool.query("DELETE FROM users WHERE id=$1",[userId]);
    await pool.end();
  }
});
