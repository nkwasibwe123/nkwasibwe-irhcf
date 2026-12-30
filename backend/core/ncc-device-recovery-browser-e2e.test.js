"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const vm=require("node:vm");
const fs=require("node:fs");
const path=require("node:path");
const html=fs.readFileSync(path.join(__dirname,"../../friends.html"),"utf8");
const panel=html.indexOf('<section class="feed-panel" id="nccDeviceRecoveryPanel"');
const start=html.indexOf("<script>",panel),end=html.indexOf("</script>",start);
assert.ok(panel>=0&&start>panel&&end>start);
const source=html.slice(start+8,end);

test("actual NCC recovery browser flow stages, verifies and activates replacement device key",async()=>{
 const databases=new Map(),listeners={},requests=[];
 function dbFor(name){
  if(!databases.has(name))databases.set(name,{stores:new Map()});
  const state=databases.get(name);
  return {
   objectStoreNames:{contains:store=>state.stores.has(store)},
   createObjectStore(store){if(!state.stores.has(store))state.stores.set(store,new Map());return{};},
   transaction(storeName){
    if(!state.stores.has(storeName))throw new Error("missing store "+storeName);
    const records=state.stores.get(storeName),tx={oncomplete:null,onerror:null};
    tx.objectStore=()=>({
     put(value,key){records.set(key,value);queueMicrotask(()=>tx.oncomplete?.());},
     get(key){const request={};queueMicrotask(()=>{request.result=records.get(key)||null;request.onsuccess?.();});return request;},
     delete(key){records.delete(key);queueMicrotask(()=>tx.oncomplete?.());}
    });
    return tx;
   },
   close(){}
  };
 }
 const indexedDB={open(name){const request={};queueMicrotask(()=>{request.result=dbFor(name);const needsUpgrade=!request.result.objectStoreNames.contains(name==="irhcf-ncc-device-key-v1"?"device":"pending");if(needsUpgrade)request.onupgradeneeded?.();request.onsuccess?.();});return request;}};
 const elements={
  nccRecoveryStartDevice:{disabled:false,addEventListener(type,fn){listeners.start=fn;}},
  nccRecoveryDeviceStatus:{textContent:""},
  nccRecoveryDevicePending:{hidden:true},
  nccRecoveryDeviceCountdown:{textContent:""},
  nccRecoveryDeviceCode:{value:""},
  nccRecoveryDeviceMethods:{hidden:true},
  nccRecoveryDevicePassword:{value:""},
  nccRecoveryDevicePasswordComplete:{disabled:false,addEventListener(type,fn){listeners.password=fn;}},
  nccRecoveryDeviceGoogleComplete:{disabled:false,addEventListener(type,fn){listeners.google=fn;}}
 };
 const localStorage={getItem:key=>key==="nkwasibwe_auth_token"?"account-token":null};
 const challenge="server-one-time-replacement-challenge";
 let beginBody=null,completeBody=null;
 const fetch=async(url,options={})=>{
  requests.push({url,options});
  const pathname=new URL(url).pathname;
  if(pathname.endsWith("/begin")){
   beginBody=JSON.parse(options.body);
   return{ok:true,json:async()=>({success:true,recovery:{requestId:"dddddddd-dddd-4ddd-8ddd-dddddddddddd",challenge,recoverAfter:new Date(Date.now()-60000).toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()}})};
  }
  if(pathname.endsWith("/complete")){
   completeBody=JSON.parse(options.body);
   const publicKey=await crypto.webcrypto.subtle.importKey("jwk",beginBody.publicKey,{name:"ECDSA",namedCurve:"P-256"},true,["verify"]);
   const valid=await crypto.webcrypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},publicKey,Buffer.from(completeBody.signature,"base64url"),new TextEncoder().encode(challenge));
   assert.equal(valid,true,"replacement key must sign the server recovery challenge");
   return{ok:true,json:async()=>({success:true,recovery:{success:true}})};
  }
  throw new Error("Unexpected recovery endpoint "+pathname);
 };
 const window={IRHCF_API_BASE_URL:"https://irhcf.example",location:{href:"https://irhcf.example/friends.html"},crypto:crypto.webcrypto,indexedDB,addEventListener(){},removeEventListener(){}};
 vm.runInNewContext(source,{window,document:{getElementById:id=>elements[id]||null},localStorage,indexedDB,crypto:crypto.webcrypto,fetch,btoa,URL,TextEncoder,Uint8Array,Date,setTimeout,clearTimeout,setInterval:()=>1,clearInterval,queueMicrotask,console},{timeout:1000});
 assert.equal(typeof listeners.start,"function");
 await listeners.start();
 assert.ok(beginBody?.publicKey,elements.nccRecoveryDeviceStatus.textContent+"; requests="+requests.map(x=>x.url).join(","));
 assert.equal(beginBody.replacementDeviceId.length,36);
 assert.equal(elements.nccRecoveryDeviceMethods.hidden,false);
 assert.equal(elements.nccRecoveryDevicePending.hidden,false);
 elements.nccRecoveryDeviceCode.value="NCC-ONE-TIME-RECOVERY-CODE";
 elements.nccRecoveryDevicePassword.value="test-account-password";
 await listeners.password();
 assert.ok(completeBody);
 assert.equal(completeBody.recoveryCode,"NCC-ONE-TIME-RECOVERY-CODE");
 assert.deepEqual(completeBody.identityProof,{method:"password",password:"test-account-password"});
 assert.equal(elements.nccRecoveryDevicePassword.value,"");
 assert.equal(elements.nccRecoveryDeviceCode.value,"");
 const deviceDb=databases.get("irhcf-ncc-device-key-v1");
 const deviceRecord=deviceDb.stores.get("device").get("current");
 assert.ok(deviceRecord?.privateKey);
 assert.equal(deviceRecord.privateKey.extractable,false);
 assert.equal(deviceRecord.deviceId,beginBody.replacementDeviceId);
 assert.equal(deviceRecord.enrolled,true);
 assert.equal(deviceDb.stores.get("device").has("pending"),false);
 const recoveryDb=databases.get("irhcf-ncc-device-recovery-v1");
 assert.equal(recoveryDb.stores.get("pending").has("current"),false);
 for(const state of databases.values())for(const records of state.stores.values())for(const value of records.values()){
  const text=JSON.stringify(value);
  assert.equal(text.includes("NCC-ONE-TIME-RECOVERY-CODE"),false);
  assert.equal(text.includes("test-account-password"),false);
 }
 const completeRequest=requests.find(x=>new URL(x.url).pathname.endsWith("/complete"));
 assert.equal(completeRequest.options.cache,"no-store");
 assert.equal(completeRequest.options.credentials,"omit");
 assert.equal(completeRequest.options.headers.Authorization,"Bearer account-token");
 assert.match(elements.nccRecoveryDeviceStatus.textContent,/recovery completed/i);
});
