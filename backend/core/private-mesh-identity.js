"use strict";
const crypto=require("node:crypto");
const CHALLENGE_TTL_MS=5*60*1000;
const ALLOWED_NODE_SCOPES=new Set(["health_read","task_submit","artifact_read","private_sync"]);
function clean(v,max=500){return String(v??"").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max);}
function createEnrollmentChallenge({ownerUserId,nodeLabel,now=Date.now()}={}){
  const owner=Number(ownerUserId),label=clean(nodeLabel,80);
  if(!Number.isSafeInteger(owner)||owner<=0)throw new Error("A valid owner account is required.");
  if(!label)throw new Error("A node label is required.");
  const challengeId=crypto.randomUUID(),nonce=crypto.randomBytes(32).toString("base64url");
  const expiresAt=new Date(now+CHALLENGE_TTL_MS).toISOString();
  const message=["nkwasibwe-irhcf-mesh-enroll","v1",challengeId,String(owner),label,nonce,expiresAt].join(":");
  return {challengeId,ownerUserId:owner,nodeLabel:label,nonce,expiresAt,message,consumed:false};
}
function verifyEnrollmentProof({challenge,publicKeyPem,signature,ownerUserId,now=Date.now()}={}){
  if(!challenge||challenge.consumed===true)return {verified:false,code:"CHALLENGE_INVALID_OR_USED"};
  if(Number(ownerUserId)!==Number(challenge.ownerUserId))return {verified:false,code:"OWNER_MISMATCH"};
  const expiry=Date.parse(challenge.expiresAt);
  if(!Number.isFinite(expiry)||expiry<=now)return {verified:false,code:"CHALLENGE_EXPIRED"};
  if(!clean(publicKeyPem,5000)||!clean(signature,1000))return {verified:false,code:"PUBLIC_KEY_AND_SIGNATURE_REQUIRED"};
  try{
    const publicKey=crypto.createPublicKey(publicKeyPem);
    if(publicKey.asymmetricKeyType!=="ed25519")return {verified:false,code:"ED25519_KEY_REQUIRED"};
    const signatureBytes=Buffer.from(signature,"base64");
    if(signatureBytes.length!==64||signatureBytes.toString("base64").replace(/=+$/,"")!==String(signature).replace(/=+$/,""))return {verified:false,code:"SIGNATURE_FORMAT_INVALID"};
    const verified=crypto.verify(null,Buffer.from(challenge.message,"utf8"),publicKey,signatureBytes);
    if(!verified)return {verified:false,code:"SIGNATURE_INVALID"};
    const nodeId=crypto.createHash("sha256").update(publicKey.export({type:"spki",format:"der"})).digest("hex");
    return {verified:true,code:"NODE_PROOF_VERIFIED",nodeId,ownerUserId:Number(challenge.ownerUserId),nodeLabel:clean(challenge.nodeLabel,80),publicKeyPem};
  }catch{return {verified:false,code:"PUBLIC_KEY_INVALID"};}
}
function evaluatePeerAuthorization({node,ownerUserId,scope,now=Date.now()}={}){
  if(!node||node.status!=="active"||node.revokedAt)return {allowed:false,code:"NODE_NOT_ACTIVE"};
  if(Number(node.ownerUserId)!==Number(ownerUserId))return {allowed:false,code:"NODE_OWNER_MISMATCH"};
  const expiry=Date.parse(node.expiresAt);
  if(!Number.isFinite(expiry)||expiry<=now)return {allowed:false,code:"NODE_LEASE_EXPIRED"};
  if(!ALLOWED_NODE_SCOPES.has(scope)||!Array.isArray(node.scopes)||!node.scopes.includes(scope))return {allowed:false,code:"NODE_SCOPE_NOT_GRANTED"};
  return {allowed:true,code:"PEER_AUTHORIZED",nodeId:clean(node.nodeId,128),scope};
}
module.exports={CHALLENGE_TTL_MS,ALLOWED_NODE_SCOPES,createEnrollmentChallenge,verifyEnrollmentProof,evaluatePeerAuthorization};
