"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const vm=require("node:vm");
const fs=require("node:fs");
const path=require("node:path");
const html=fs.readFileSync(path.join(__dirname,"../../friends.html"),"utf8");
const panel=html.indexOf('<section class="feed-panel" id="nccDeviceEnrollmentPanel"');
const start=html.indexOf("<script>",panel),end=html.indexOf("</script>",start);
assert.ok(panel>=0&&start>panel&&end>start);
const source=html.slice(start+8,end);

test("actual NCC enrollment script stores a non-exportable P-256 key and signs server challenge",async()=>{
 const records=new Map();let storeCreated=false,bound=false;const listeners={};const requests=[];
 const db={
  objectStoreNames:{contains:()=>storeCreated},
  createObjectStore(){storeCreated=true;return{};},
  transaction(){
   const tx={oncomplete:null,onerror:null,objectStore(){return{
    put(value,key){records.set(key,value);queueMicrotask(()=>tx.oncomplete?.());},
    get(key){const request={};queueMicrotask(()=>{request.result=records.get(key)||null;request.onsuccess?.();});return request;}
   };}};
   return tx;
  },
  close(){}
 };
 const indexedDB={open(){const request={result:db};queueMicrotask(()=>{if(!storeCreated)request.onupgradeneeded?.();request.onsuccess?.();});return request;}};
 const elements={
  nccDeviceEnrollButton:{disabled:false,addEventListener(type,fn){listeners[type]=fn;}},
  nccDeviceEnrollStatus:{textContent:""}
 };
 const localStorage={getItem:key=>key==="nkwasibwe_auth_token"?"test-account-token":null};
 const challenge="test-one-time-ncc-device-challenge";
 const fetch=async(url,options={})=>{
  requests.push({url,options});
  const path=new URL(url).pathname;
  if(path.endsWith("/ncc/device/status"))return{ok:true,json:async()=>({success:true,bound,device:bound?{status:"active"}:undefined})};
  if(path.endsWith("/ncc/device/challenge"))return{ok:true,json:async()=>({success:true,challengeId:"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",challenge})};
  if(path.endsWith("/ncc/device/enroll")){
   const body=JSON.parse(options.body);
   assert.equal("privateKey" in body,false);
   const valid=await crypto.webcrypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},await crypto.webcrypto.subtle.importKey("jwk",body.publicKey,{name:"ECDSA",namedCurve:"P-256"},true,["verify"]),Buffer.from(body.signature,"base64url"),new TextEncoder().encode(challenge));
   assert.equal(valid,true,"server must verify the signed enrollment challenge");
   bound=true;
   return{ok:true,status:201,json:async()=>({success:true,device:{deviceId:"cccccccc-cccc-4ccc-8ccc-cccccccccccc",status:"active"}})};
  }
  throw new Error("Unexpected NCC endpoint: "+path);
 };
 const window={IRHCF_API_BASE_URL:"https://irhcf.example",crypto:crypto.webcrypto,indexedDB,addEventListener(){}};
 vm.runInNewContext(source,{window,document:{getElementById:id=>elements[id]||null},localStorage,indexedDB,crypto:crypto.webcrypto,fetch,btoa,TextEncoder,Uint8Array,Date,setTimeout,clearTimeout,queueMicrotask,console},{timeout:1000});
 for(let i=0;i<30&&!requests.some(x=>new URL(x.url).pathname.endsWith("/ncc/device/status"));i++)await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(typeof listeners.click,"function");
 await listeners.click();
 const saved=records.get("current");
 assert.ok(saved?.privateKey);
 assert.equal(saved.privateKey.extractable,false);
 assert.equal(saved.deviceId,"cccccccc-cccc-4ccc-8ccc-cccccccccccc");
 assert.equal(saved.enrolled,true);
 assert.ok(requests.some(x=>new URL(x.url).pathname.endsWith("/ncc/device/challenge")));
 assert.ok(requests.some(x=>new URL(x.url).pathname.endsWith("/ncc/device/enroll")));
 assert.match(elements.nccDeviceEnrollStatus.textContent,/active NCC device key/);
});
