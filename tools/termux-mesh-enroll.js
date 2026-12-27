"use strict";
const crypto=require("node:crypto");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
function validateApiBase(value){
  const url=new URL(String(value||""));
  const host=url.hostname.replace(/^\[|\]$/g,"").toLowerCase();
  const loopback=["localhost","127.0.0.1","::1"].includes(host);
  if(url.protocol!=="https:"&&!loopback)throw new Error("Mesh enrollment requires HTTPS; plain HTTP is allowed only for loopback testing.");
  if(url.username||url.password||url.search||url.hash)throw new Error("IRHCF API base URL must not contain credentials, query or fragment.");
  return url.toString().replace(/\/$/,"");
}
function loadOrCreateNodeKeys(nodeDir){
  fs.mkdirSync(nodeDir,{recursive:true,mode:0o700});
  const dirStat=fs.lstatSync(nodeDir);
  if(dirStat.isSymbolicLink()||!dirStat.isDirectory())throw new Error("Mesh node key directory must be a real directory.");
  fs.chmodSync(nodeDir,0o700);
  const privatePath=path.join(nodeDir,"private-key.pem");
  let privateKey;
  try{
    const stat=fs.lstatSync(privatePath);
    if(stat.isSymbolicLink()||!stat.isFile())throw new Error("Mesh private key path is not a regular file.");
    privateKey=crypto.createPrivateKey(fs.readFileSync(privatePath,"utf8"));
    fs.chmodSync(privatePath,0o600);
    if(privateKey.asymmetricKeyType!=="ed25519")throw new Error("Existing mesh key is not Ed25519.");
  }catch(error){
    if(error.code!=="ENOENT")throw error;
    const pair=crypto.generateKeyPairSync("ed25519");
    const pem=pair.privateKey.export({type:"pkcs8",format:"pem"});
    const fd=fs.openSync(privatePath,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY,0o600);
    try{fs.writeFileSync(fd,pem,"utf8");}finally{fs.closeSync(fd);}
    privateKey=pair.privateKey;
  }
  const publicKey=crypto.createPublicKey(privateKey);
  return {privateKey,publicKeyPem:publicKey.export({type:"spki",format:"pem"}),privatePath};
}
async function postJson(fetchImpl,url,token,body){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetchImpl(url,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(body),redirect:"error",signal:controller.signal});
    const payload=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error("IRHCF mesh endpoint returned HTTP "+response.status+" ("+String(payload.code||"REQUEST_FAILED")+").");
    return payload;
  }finally{clearTimeout(timer);}
}
async function enrollMeshNode({apiBase,token,nodeLabel,nodeDir,fetchImpl=globalThis.fetch}={}){
  const base=validateApiBase(apiBase);
  if(!token||String(token).length<20)throw new Error("A valid IRHCF login token is required in IRHCF_AUTH_TOKEN.");
  if(!nodeLabel||String(nodeLabel).trim().length>80)throw new Error("A node label of 1 to 80 characters is required.");
  const keys=loadOrCreateNodeKeys(nodeDir||path.join(os.homedir(),".config","nkwasibwe-irhcf","mesh-node"));
  const challengeResponse=await postJson(fetchImpl,base+"/api/sovereign/nodes/challenge",String(token),{nodeLabel:String(nodeLabel).trim()});
  const challenge=challengeResponse.challenge;
  if(!challenge?.challengeId||!challenge?.message)throw new Error("IRHCF returned an invalid mesh enrollment challenge.");
  const signature=crypto.sign(null,Buffer.from(challenge.message,"utf8"),keys.privateKey).toString("base64");
  const enrolled=await postJson(fetchImpl,base+"/api/sovereign/nodes/enroll",String(token),{
    challengeId:challenge.challengeId,publicKeyPem:keys.publicKeyPem,signature
  });
  if(!enrolled.node?.nodeId)throw new Error("IRHCF did not confirm private mesh node enrollment.");
  const metadata={nodeId:enrolled.node.nodeId,nodeLabel:String(nodeLabel).trim(),scopes:enrolled.node.scopes||[],status:enrolled.node.status,expiresAt:enrolled.node.expiresAt,apiBase:base,privateKeyFile:keys.privatePath,createdAt:new Date().toISOString()};
  const metadataPath=path.join(nodeDir||path.join(os.homedir(),".config","nkwasibwe-irhcf","mesh-node"),"node.json");
  try{const stat=fs.lstatSync(metadataPath);if(stat.isSymbolicLink()||!stat.isFile())throw new Error("Mesh metadata path is not a regular file.");}catch(error){if(error.code!=="ENOENT")throw error;}
  fs.writeFileSync(metadataPath,JSON.stringify(metadata,null,2)+"\n",{encoding:"utf8",mode:0o600});
  fs.chmodSync(metadataPath,0o600);
  return {nodeId:metadata.nodeId,nodeLabel:metadata.nodeLabel,scopes:metadata.scopes,status:metadata.status,expiresAt:metadata.expiresAt,metadataPath,privateKeyFile:keys.privatePath};
}
async function main(){
  const result=await enrollMeshNode({
    apiBase:process.env.IRHCF_API_BASE_URL||"https://nkwasibwe-irhcf.onrender.com",
    token:process.env.IRHCF_AUTH_TOKEN,
    nodeLabel:process.env.IRHCF_MESH_NODE_LABEL||"Android Termux node",
    nodeDir:process.env.IRHCF_MESH_NODE_DIR||path.join(os.homedir(),".config","nkwasibwe-irhcf","mesh-node")
  });
  console.log(JSON.stringify({status:"OWNER_NODE_ENROLLED",...result},null,2));
}
if(require.main===module)main().catch(error=>{console.error("[IRHCF_MESH_ENROLL]",String(error?.message||error));process.exitCode=1;});
module.exports={validateApiBase,loadOrCreateNodeKeys,enrollMeshNode};
