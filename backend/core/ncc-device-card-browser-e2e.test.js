"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const vm=require("node:vm");
const fs=require("node:fs");
const path=require("node:path");
const html=fs.readFileSync(path.join(__dirname,"../../friends.html"),"utf8");
const panel=html.indexOf('<section class="feed-panel" id="nccMemberGate"');
const start=html.indexOf("<script>",panel),end=html.indexOf("</script>",start);
assert.ok(panel>=0&&start>panel&&end>start);
const source=html.slice(start+8,end);
function waitFor(predicate,timeoutMs=1000){const began=Date.now();return new Promise((resolve,reject)=>{const poll=()=>{if(predicate())return resolve();if(Date.now()-began>timeoutMs)return reject(new Error("NCC client timed out"));setTimeout(poll,0);};poll();});}

test("actual NCC card browser script signs GET and POST using IndexedDB P-256 key",async()=>{
 const pair=await crypto.webcrypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
 const publicJwk=await crypto.webcrypto.subtle.exportKey("jwk",pair.publicKey);
 const record={privateKey:pair.privateKey,deviceId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"};
 const calls=[],listeners={};
 const elements={
  nccGateForm:{hidden:false},
  nccGateCreate:{disabled:false,addEventListener(type,fn){listeners[type]=fn;}},
  nccGateMessage:{textContent:""},
  nccGateExisting:{hidden:true},
  nccGateNumber:{textContent:""},
  nccGateCategory:{value:"7"},
  nccGateConsent:{checked:true}
 };
 const db={
  objectStoreNames:{contains:()=>true},
  transaction(){
   return {objectStore(){return {get(key){const request={};queueMicrotask(()=>{request.result=key==="current"?record:null;request.onsuccess?.();});return request;}};}};
  },
  close(){}
 };
 const indexedDB={open(){const request={};queueMicrotask(()=>{request.result=db;request.onsuccess?.();});return request;}};
 const localStorage={getItem:key=>key==="nkwasibwe_auth_token"?"test-account-token":null};
 const fetch=async(url,options={})=>{calls.push({url,options});return{ok:true,status:200,json:async()=>({success:true,card:{memberNumber:"2508712345",status:"active"}})};};
 const window={IRHCF_API_BASE_URL:"https://irhcf.example",addEventListener(){}};
 vm.runInNewContext(source,{window,document:{getElementById:id=>elements[id]||null},localStorage,indexedDB,crypto:crypto.webcrypto,fetch,btoa,TextEncoder,Uint8Array,Date,setTimeout,clearTimeout,console},{timeout:1000});
 await waitFor(()=>calls.length===1);
 assert.equal(calls[0].url,"https://irhcf.example/api/payments/nkwasibwe-pay/ncc/card");
 assert.equal(calls[0].options.headers.Authorization,"Bearer test-account-token");
 assert.equal(calls[0].options.cache,"no-store");
 assert.equal(calls[0].options.credentials,"omit");
 assert.equal(typeof listeners.click,"function");
 await listeners.click();
 assert.equal(calls.length,2);
 for(let i=0;i<calls.length;i++){
  const {url,options}=calls[i],headers=options.headers;
  const method=String(options.method||"GET").toUpperCase(),requestPath=new URL(url).pathname;
  const timestamp=headers["X-NCC-Timestamp"],nonce=headers["X-NCC-Nonce"],signature=headers["X-NCC-Signature"];
  assert.equal(headers["X-NCC-Device-ID"],record.deviceId);
  assert.match(nonce,/^[A-Za-z0-9_-]{22,128}$/);
  assert.match(signature,/^[A-Za-z0-9_-]{80,100}$/);
  const body=options.body===undefined?"":String(options.body);
  const bodyHash=crypto.createHash("sha256").update(body,"utf8").digest("hex");
  const canonical=[method,requestPath,timestamp,nonce,bodyHash].join("\n");
  assert.equal(crypto.verify("sha256",Buffer.from(canonical),{key:crypto.createPublicKey({key:publicJwk,format:"jwk"}),dsaEncoding:"ieee-p1363"},Buffer.from(signature,"base64url")),true);
  assert.equal(method,i===0?"GET":"POST");
 }
 const post=calls[1],headers=post.options.headers;
 const changed=JSON.stringify({confirmFreeCard:true,sexCode:"8",publicSexCodeConsent:true});
 const changedHash=crypto.createHash("sha256").update(changed).digest("hex");
 const changedCanonical=["POST",new URL(post.url).pathname,headers["X-NCC-Timestamp"],headers["X-NCC-Nonce"],changedHash].join("\n");
 assert.equal(crypto.verify("sha256",Buffer.from(changedCanonical),{key:crypto.createPublicKey({key:publicJwk,format:"jwk"}),dsaEncoding:"ieee-p1363"},Buffer.from(headers["X-NCC-Signature"],"base64url")),false);
});
