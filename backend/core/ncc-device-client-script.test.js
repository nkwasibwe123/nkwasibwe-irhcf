"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");

test("NCC card browser client signs GET and POST requests using enrolled IndexedDB key",()=>{
 const html=fs.readFileSync("friends.html","utf8");
 const marker='const DEVICE_DB="irhcf-ncc-device-key-v1"';
 const at=html.indexOf(marker);assert.notEqual(at,-1);
 const start=html.lastIndexOf("<script>",at),end=html.indexOf("</script>",at);
 assert.ok(start>=0&&end>start);
 const source=html.slice(start+8,end);
 assert.match(source,/crypto\.subtle\.digest\("SHA-256"/);
 assert.match(source,/X-NCC-Device-ID/);assert.match(source,/X-NCC-Timestamp/);
 assert.match(source,/X-NCC-Nonce/);assert.match(source,/X-NCC-Signature/);
 assert.match(source,/device\.privateKey/);
 assert.doesNotThrow(()=>new vm.Script(source));
});
