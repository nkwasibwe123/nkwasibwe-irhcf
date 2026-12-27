"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {loadNodeConfig,sendHeartbeat}=require("./termux-mesh-heartbeat");
test("mesh heartbeat signs a fresh nonce and sends no account bearer token",async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-heartbeat-"));
  try{
    const pair=crypto.generateKeyPairSync("ed25519");
    const privatePath=path.join(dir,"private-key.pem");
    fs.writeFileSync(privatePath,pair.privateKey.export({type:"pkcs8",format:"pem"}),{mode:0o600});
    const nodeId="a".repeat(64);
    fs.writeFileSync(path.join(dir,"node.json"),JSON.stringify({nodeId,apiBase:"https://irhcf.example",privateKeyFile:privatePath}));
    const node=loadNodeConfig(dir);
    const requests=[];
    const result=await sendHeartbeat({...node,now:Date.parse("2026-12-27T08:00:00Z"),fetchImpl:async(url,options)=>{
      requests.push({url,options});
      const body=JSON.parse(options.body);
      const message=["nkwasibwe-irhcf-mesh-heartbeat","v1",nodeId,body.timestamp,body.nonce].join(":");
      assert.equal(crypto.verify(null,Buffer.from(message),pair.publicKey,Buffer.from(body.signature,"base64")),true);
      return response({heartbeat:{nodeId,lastSeenAt:body.timestamp}});
    }});
    assert.equal(result.nodeId,nodeId);
    assert.equal(requests.length,1);
    assert.equal(requests[0].options.headers.authorization,undefined);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test("mesh heartbeat refuses symlinked private key files",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-heartbeat-link-"));
  const outside=path.join(dir,"outside.pem"),privatePath=path.join(dir,"private-key.pem");
  try{
    const pair=crypto.generateKeyPairSync("ed25519");
    fs.writeFileSync(outside,pair.privateKey.export({type:"pkcs8",format:"pem"}));
    fs.symlinkSync(outside,privatePath);
    fs.writeFileSync(path.join(dir,"node.json"),JSON.stringify({nodeId:"b".repeat(64),apiBase:"https://irhcf.example",privateKeyFile:privatePath}));
    assert.throws(()=>loadNodeConfig(dir));
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
function response(payload,status=200){return {ok:status>=200&&status<300,status,json:async()=>payload};}
