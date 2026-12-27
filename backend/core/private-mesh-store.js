"use strict";
const {createEnrollmentChallenge,verifyEnrollmentProof,evaluatePeerAuthorization}=require("./private-mesh-identity");
function fail(code,message){const e=new Error(message);e.code=code;return e;}
async function ensurePrivateMeshSchema(pool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS irhcf_mesh_enrollment_challenges(
      challenge_id UUID PRIMARY KEY,
      owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      node_label TEXT NOT NULL CHECK(length(trim(node_label)) BETWEEN 1 AND 80),
      nonce TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_irhcf_mesh_challenges_owner ON irhcf_mesh_enrollment_challenges(owner_user_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS irhcf_mesh_nodes(
      node_id CHAR(64) PRIMARY KEY,
      owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      node_label TEXT NOT NULL CHECK(length(trim(node_label)) BETWEEN 1 AND 80),
      public_key_pem TEXT NOT NULL,
      scopes JSONB NOT NULL DEFAULT '["health_read"]'::jsonb,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_irhcf_mesh_nodes_owner ON irhcf_mesh_nodes(owner_user_id,status,created_at DESC);
  `);
}
async function createNodeChallenge(pool,{ownerUserId,nodeLabel,now=Date.now()}={}){
  const challenge=createEnrollmentChallenge({ownerUserId,nodeLabel,now});
  const active=await pool.query(
    "SELECT COUNT(*)::int AS count FROM irhcf_mesh_enrollment_challenges WHERE owner_user_id=$1 AND consumed_at IS NULL AND expires_at>$2",
    [Number(ownerUserId),new Date(now).toISOString()]
  );
  if(Number(active.rows?.[0]?.count||0)>=5)throw fail("MESH_CHALLENGE_RATE_LIMIT","Too many active enrollment challenges.");
  await pool.query(
    "INSERT INTO irhcf_mesh_enrollment_challenges(challenge_id,owner_user_id,node_label,nonce,expires_at) VALUES($1,$2,$3,$4,$5)",
    [challenge.challengeId,challenge.ownerUserId,challenge.nodeLabel,challenge.nonce,challenge.expiresAt]
  );
  return {challengeId:challenge.challengeId,nodeLabel:challenge.nodeLabel,message:challenge.message,expiresAt:challenge.expiresAt};
}
async function enrollNode(pool,{ownerUserId,challengeId,publicKeyPem,signature,now=Date.now()}={}){
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const found=await client.query(
      "SELECT challenge_id,owner_user_id,node_label,nonce,expires_at,consumed_at FROM irhcf_mesh_enrollment_challenges WHERE challenge_id=$1 AND owner_user_id=$2 FOR UPDATE",
      [String(challengeId),Number(ownerUserId)]
    );
    if(!found.rows.length)throw fail("MESH_CHALLENGE_NOT_FOUND","Enrollment challenge was not found.");
    const row=found.rows[0];
    if(row.consumed_at)throw fail("MESH_CHALLENGE_ALREADY_USED","Enrollment challenge has already been used.");
    const challenge={
      challengeId:row.challenge_id,ownerUserId:Number(row.owner_user_id),nodeLabel:row.node_label,
      nonce:row.nonce,expiresAt:new Date(row.expires_at).toISOString(),consumed:false,
      message:["nkwasibwe-irhcf-mesh-enroll","v1",row.challenge_id,String(row.owner_user_id),row.node_label,row.nonce,new Date(row.expires_at).toISOString()].join(":")
    };
    const proof=verifyEnrollmentProof({challenge,publicKeyPem,signature,ownerUserId,now});
    if(!proof.verified)throw fail(proof.code,"Node ownership proof was rejected.");
    const duplicate=await client.query("SELECT node_id FROM irhcf_mesh_nodes WHERE node_id=$1",[proof.nodeId]);
    if(duplicate.rows.length)throw fail("MESH_NODE_ALREADY_ENROLLED","This node identity is already enrolled.");
    const expiresAt=new Date(now+365*24*60*60*1000).toISOString();
    await client.query(
      "INSERT INTO irhcf_mesh_nodes(node_id,owner_user_id,node_label,public_key_pem,scopes,expires_at) VALUES($1,$2,$3,$4,$5::jsonb,$6)",
      [proof.nodeId,proof.ownerUserId,proof.nodeLabel,proof.publicKeyPem,JSON.stringify(["health_read"]),expiresAt]
    );
    await client.query("UPDATE irhcf_mesh_enrollment_challenges SET consumed_at=$2 WHERE challenge_id=$1 AND consumed_at IS NULL",[row.challenge_id,new Date(now).toISOString()]);
    await client.query("COMMIT");
    return {nodeId:proof.nodeId,nodeLabel:proof.nodeLabel,scopes:["health_read"],status:"active",expiresAt};
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
}
async function listOwnedNodes(pool,ownerUserId){
  const r=await pool.query(
    "SELECT node_id,node_label,scopes,status,expires_at,revoked_at,created_at,last_seen_at FROM irhcf_mesh_nodes WHERE owner_user_id=$1 ORDER BY created_at DESC LIMIT 100",
    [Number(ownerUserId)]
  );
  return r.rows;
}
async function revokeOwnedNode(pool,{ownerUserId,nodeId,now=Date.now()}={}){
  const r=await pool.query(
    "UPDATE irhcf_mesh_nodes SET status='revoked',revoked_at=$3 WHERE node_id=$1 AND owner_user_id=$2 AND status='active' RETURNING node_id,status,revoked_at",
    [String(nodeId),Number(ownerUserId),new Date(now).toISOString()]
  );
  return r.rows[0]||null;
}
async function authorizeEnrolledNode(pool,{nodeId,ownerUserId,scope,now=Date.now()}={}){
  const r=await pool.query(
    "SELECT node_id,owner_user_id,scopes,status,expires_at,revoked_at FROM irhcf_mesh_nodes WHERE node_id=$1 AND owner_user_id=$2 LIMIT 1",
    [String(nodeId),Number(ownerUserId)]
  );
  if(!r.rows.length)return {allowed:false,code:"NODE_NOT_FOUND"};
  return evaluatePeerAuthorization({node:{...r.rows[0],ownerUserId:Number(r.rows[0].owner_user_id),nodeId:String(r.rows[0].node_id),expiresAt:new Date(r.rows[0].expires_at).toISOString()},ownerUserId,scope,now});
}
module.exports={ensurePrivateMeshSchema,createNodeChallenge,enrollNode,listOwnedNodes,revokeOwnedNode,authorizeEnrolledNode};
