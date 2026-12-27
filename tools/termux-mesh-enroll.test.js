"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {validateApiBase,loadOrCreateNodeKeys,enrollMeshNode}=require("./termux-mesh-enroll");
test("mesh enrollment API requires HTTPS except loopback",()=>{
  assert.equal(validateApiBase("https://example.com/"),"https://example.com");
  assert.equal(validateApiBase("http://127.0.0.1:8080"),"http://127.0.0.1:8080");
  assert.throws(()=>validateApiBase("http://example.com"));
});
test("mesh node key persists locally with owner-only file permissions",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-mesh-key-"));
  try{
    const first=loadOrCreateNodeKeys(dir),second=loadOrCreateNodeKeys(dir);
    assert.equal(first.publicKeyPem,second.publicKeyPem);
    assert.equal(fs.statSync(first.privatePath).mode&0o777,0o600);
    assert.equal(crypto.createPublicKey(fs.readFileSync(first.privatePath,"utf8")).asymmetricKeyType,"ed25519");
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test("Termux mesh enrollment signs a one-time challenge and never persists the login token",async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-mesh-enroll-"));
  const calls=[],challenge={challengeId:"123e4567-e89b-12d3-a456-426614174000",message:"signed enrollment challenge"};
  try{
    const result=await enrollMeshNode({apiBase:"https://irhcf.example",token:"x".repeat(40),nodeLabel:"My Android",nodeDir:dir,fetchImpl:async(url,options)=>{
      calls.push({url,options});
      if(url.endsWith("/nodes/challenge"))return response({challenge});
      const body=JSON.parse(options.body);
      const publicKey=crypto.createPublicKey(body.publicKeyPem);
      assert.equal(crypto.verify(null,Buffer.from(challenge.message),publicKey,Buffer.from(body.signature,"base64")),true);
      return response({node:{nodeId:"a".repeat(64),nodeLabel:"My Android",scopes:["health_read"],status:"active",expiresAt:"2027-12-27T00:00:00.000Z"}});
    }});
    assert.equal(result.status,"active");
    assert.equal(calls.length,2);
    assert.equal(calls[0].options.headers.authorization,"Bearer "+"x".repeat(40));
    const metadata=fs.readFileSync(path.join(dir,"node.json"),"utf8");
    assert.equal(metadata.includes("x".repeat(40)),false);
    assert.equal(fs.readFileSync(result.privateKeyFile,"utf8").includes("PRIVATE KEY"),true);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
function response(payload,status=200){return {ok:status>=200&&status<300,status,json:async()=>payload};}

test("mesh enrollment refuses a symlinked metadata file",async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-mesh-meta-"));
  const outside=path.join(dir,"outside.json");
  const metadata=path.join(dir,"node.json");
  try{
    fs.writeFileSync(outside,"untouched");
    fs.symlinkSync(outside,metadata);
    await assert.rejects(()=>enrollMeshNode({apiBase:"https://irhcf.example",token:"x".repeat(40),nodeLabel:"My Android",nodeDir:dir,fetchImpl:async(url)=>url.endsWith("/nodes/challenge")?response({challenge:{challengeId:"123e4567-e89b-12d3-a456-426614174000",message:"x"}}):response({node:{nodeId:"b".repeat(64),status:"active",scopes:["health_read"]}})}));
    assert.equal(fs.readFileSync(outside,"utf8"),"untouched");
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
