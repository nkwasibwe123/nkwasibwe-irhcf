"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const html=fs.readFileSync(require("node:path").resolve(__dirname,"../../friends.html"),"utf8");
const marker='const API_BASE = window.IRHCF_API_BASE_URL';
const offset=html.indexOf(marker);
assert.notEqual(offset,-1,"social client script must exist");
const start=html.lastIndexOf("<script>",offset),end=html.indexOf("</script>",offset);
assert.ok(start>=0&&end>offset,"social client script bounds must exist");
const source=html.slice(start+"<script>".length,end);
test("NCC social browser client script parses",()=>assert.doesNotThrow(()=>new vm.Script(source)));
test("shared social fetch requires an enrolled non-exportable NCC device key",()=>{
  assert.match(html,/window\.IRHCFNCCDeviceSignedFetch=signedSocialFetch/);
  assert.match(html,/device\?\.enrolled!==true/);
  assert.match(html,/device\?\.privateKey/);
  assert.match(html,/await \\(nccDevicePromise=nccGetDevice\\(\\)\\.finally/);
  assert.match(html,/NCC_DEVICE_ENROLLMENT_REQUIRED/);
});
test("social signatures bind origin, full path and query, method, nonce and body hash",()=>{
  assert.match(html,/target\.origin!==apiOrigin/);
  assert.match(html,/target\.pathname\+target\.search/);
  assert.match(html,/const canonical=\[method,signedPath,timestamp,nonce,bodyHash\]\.join\("\\n"\)/);
  assert.match(html,/crypto\.subtle\.digest\("SHA-256"/);
  assert.match(html,/"X-NCC-Device-ID"/);
  assert.match(html,/"X-NCC-Timestamp"/);
  assert.match(html,/"X-NCC-Nonce"/);
  assert.match(html,/"X-NCC-Signature"/);
});
test("JSON APIs, SSE, internal media and private document downloads use signed fetch",()=>{
  assert.match(source,/IRHCFNCCDeviceSignedFetch\(API_BASE\+path/);
  assert.match(source,/IRHCFNCCDeviceSignedFetch\(API_BASE\+"\/api\/social\/events/);
  assert.match(source,/IRHCFNCCDeviceSignedFetch\(url/);
  assert.match(source,/IRHCFNCCDeviceSignedFetch\(API_BASE\+"\/api\/social\/profile\/documents/);
  assert.doesNotMatch(source,/fetch\(API_BASE\+path/);
  assert.doesNotMatch(source,/fetch\(API_BASE\+"\/api\/social\/events/);
  assert.doesNotMatch(source,/fetch\("\/api\/social\/profile\/documents/);
});
