"use strict";
const crypto=require("node:crypto");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {validateApiBase}=require("./termux-mesh-enroll");
function loadNodeConfig(nodeDir=path.join(os.homedir(),".config","nkwasibwe-irhcf","mesh-node")){
  const dir=fs.realpathSync(nodeDir);
  const metadataPath=path.join(dir,"node.json"),stat=fs.lstatSync(metadataPath);
  if(stat.isSymbolicLink()||!stat.isFile())throw new Error("Mesh node metadata must be a regular file.");
  const metadata=JSON.parse(fs.readFileSync(metadataPath,"utf8"));
  if(!/^[a-f0-9]{64}$/i.test(String(metadata.nodeId||"")))throw new Error("Mesh node metadata has an invalid node ID.");
  const apiBase=validateApiBase(metadata.apiBase);
  const privatePath=path.resolve(String(metadata.privateKeyFile||""));
  if(!privatePath.startsWith(dir+path.sep))throw new Error("Mesh private key must remain inside the node key directory.");
  const keyStat=fs.lstatSync(privatePath);
  if(keyStat.isSymbolicLink()||!keyStat.isFile())throw new Error("Mesh private key path is not a regular file.");
  const privateKey=crypto.createPrivateKey(fs.readFileSync(privatePath,"utf8"));
  if(privateKey.asymmetricKeyType!=="ed25519")throw new Error("Mesh node key is not Ed25519.");
  return {nodeId:metadata.nodeId,apiBase,privateKey};
}
async function sendHeartbeat({nodeId,apiBase,privateKey,fetchImpl=globalThis.fetch,now=Date.now()}={}){
  const timestamp=new Date(now).toISOString(),nonce=crypto.randomBytes(24).toString("base64url");
  const message=["nkwasibwe-irhcf-mesh-heartbeat","v1",nodeId,timestamp,nonce].join(":");
  const signature=crypto.sign(null,Buffer.from(message,"utf8"),privateKey).toString("base64");
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetchImpl(apiBase+"/api/sovereign/nodes/"+encodeURIComponent(nodeId)+"/heartbeat",{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({timestamp,nonce,signature}),redirect:"error",signal:controller.signal
    });
    const payload=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error("IRHCF mesh heartbeat rejected with HTTP "+response.status+" ("+String(payload.code||"HEARTBEAT_FAILED")+").");
    return payload.heartbeat;
  }finally{clearTimeout(timer);}
}
async function main(){
  const nodeDir=process.env.IRHCF_MESH_NODE_DIR||path.join(os.homedir(),".config","nkwasibwe-irhcf","mesh-node");
  const node=loadNodeConfig(nodeDir);
  if(process.argv.includes("--watch")){
    const interval=Math.max(15000,Math.min(300000,Number(process.env.IRHCF_MESH_HEARTBEAT_INTERVAL_MS)||30000));
    console.log("[IRHCF_MESH] Heartbeat running for node "+node.nodeId);
    while(true){
      try{const result=await sendHeartbeat(node);console.log(JSON.stringify({status:"MESH_NODE_ALIVE",...result}));}
      catch(error){console.error("[IRHCF_MESH] "+String(error?.message||error));}
      await new Promise(resolve=>setTimeout(resolve,interval));
    }
  }
  const result=await sendHeartbeat(node);
  console.log(JSON.stringify({status:"MESH_NODE_ALIVE",...result},null,2));
}
if(require.main===module)main().catch(error=>{console.error("[IRHCF_MESH_HEARTBEAT]",String(error?.message||error));process.exitCode=1;});
module.exports={loadNodeConfig,sendHeartbeat};
