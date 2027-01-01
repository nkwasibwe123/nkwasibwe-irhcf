"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const {webcrypto}=require("node:crypto");
const source=fs.readFileSync(path.join(__dirname,"..","..","app.js"),"utf8");
const start=source.indexOf("async function attachNccDeviceProof");
const end=source.indexOf("\n\nasync function apiRequest",start);
assert.ok(start>=0&&end>start,"NCC app signing helper must exist");
const helper=source.slice(start,end);
test("main app JavaScript parses and routes NCC card requests through device proof",()=>{
  assert.doesNotThrow(()=>new vm.Script(source));
  assert.match(source,/await attachNccDeviceProof\(endpoint, fetchOptions, headers\)/);
  assert.match(helper,/irhcf-ncc-device-key-v1/);
  assert.match(helper,/device\?\.enrolled !== true/);
  assert.match(helper,/X-NCC-Device-ID/);
  assert.match(helper,/X-NCC-Timestamp/);
  assert.match(helper,/X-NCC-Nonce/);
  assert.match(helper,/X-NCC-Signature/);
  assert.match(helper,/\.join\("\\n"\)/);
});
test("main app creates a valid P-256 signature for exact NCC card path and body",async()=>{
  const pair=await webcrypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const device={enrolled:true,deviceId:"f8b7d2f0-14f1-4a8e-9e3b-0f9b7d1a8c55",privateKey:pair.privateKey};
  const db = {
    objectStoreNames: { contains: () => true },
    close() {},
    transaction() {
      return {
        objectStore() {
          return {
            get() {
              const request = {};
              queueMicrotask(() => {
                request.result = device;
                request.onsuccess?.();
              });
              return request;
            }
          };
        }
      };
    }
  };
  const idb={open(){const request={result:db};queueMicrotask(()=>request.onsuccess?.());return request;}};
  const context={window:{crypto:webcrypto,indexedDB:idb},indexedDB:idb,crypto:webcrypto,TextEncoder,Uint8Array,Promise,Date,
    btoa:value=>Buffer.from(value,"binary").toString("base64")};
  vm.runInNewContext(helper,context);
  const headers={};
  await context.attachNccDeviceProof("/api/payments/nkwasibwe-pay/ncc/card/issue",{method:"POST",body:'{"confirmFreeCard":true}'},headers);
  assert.equal(headers["X-NCC-Device-ID"],device.deviceId);
  const bodyHash=Buffer.from(await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode('{"confirmFreeCard":true}'))).toString("hex");
  const canonical=["POST","/api/payments/nkwasibwe-pay/ncc/card/issue",headers["X-NCC-Timestamp"],headers["X-NCC-Nonce"],bodyHash].join("\n");
  const signature=Buffer.from(headers["X-NCC-Signature"],"base64url");
  assert.equal(await webcrypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},pair.publicKey,signature,new TextEncoder().encode(canonical)),true);
});
test("main app does not attach NCC device headers to unrelated API endpoints",async()=>{
  const context={window:{},indexedDB:{open(){throw new Error("must not access IndexedDB");}}};
  vm.runInNewContext(helper,context);
  const headers={};
  await context.attachNccDeviceProof("/api/chat",{method:"POST",body:"{}"},headers);
  assert.deepEqual(headers,{});
});
