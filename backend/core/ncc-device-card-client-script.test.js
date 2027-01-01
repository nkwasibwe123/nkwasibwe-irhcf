"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const html=fs.readFileSync(path.join(__dirname,"..","..","friends.html"),"utf8");
const marker='<section class="feed-panel" id="nccMemberGate"';
const panel=html.indexOf(marker);
assert.notEqual(panel,-1,"NCC member card panel must exist");
const start=html.indexOf("<script>",panel),end=html.indexOf("</script>",start);
assert.ok(start>panel&&end>start,"NCC member card script must exist");
const source=html.slice(start+"<script>".length,end);
test("NCC card browser client script parses",()=>assert.doesNotThrow(()=>new vm.Script(source)));
test("card requests sign method, exact path, timestamp, nonce and body hash",()=>{
  assert.match(source,/crypto\.subtle\.digest\("SHA-256"/);
  assert.match(source,/const canonical=\[method,path,timestamp,nonce,bodyHash\]\.join\("\\n"\)/);
  assert.match(source,/"X-NCC-Device-ID"/);
  assert.match(source,/"X-NCC-Signature"/);
});
test("card client retrieves non-exportable key from the enrollment IndexedDB record",()=>{
  assert.match(source,/irhcf-ncc-device-key-v1/);
  assert.match(source,/get\("current"\)/);
  assert.match(source,/device\?\.privateKey&&device\?\.deviceId/);
  assert.doesNotMatch(source,/localStorage\.setItem\([^,]*DEVICE/);
});

test("card page uses the NCC API mount and does not ask for sex-category data",()=>{
  assert.match(source,/call\("\/api\/ncc\/card"\)/);
  assert.match(source,/call\("\/api\/ncc\/card\/issue"/);
  assert.doesNotMatch(source,/nccGateCategory|nccGateConsent|sexCode|publicSexCodeConsent/);
  assert.match(html,/created automatically when your Nkwasibwe IRHCF account is created/);
});

test("NCC social pages retain the signed-fetch bridge required by existing features",()=>{
  assert.match(html,/window\.IRHCFNCCDeviceSignedFetch=signedSocialFetch/);
  assert.match(html,/async function signedSocialFetch\(url,options=\{\}\)/);
  assert.ok((html.match(/IRHCFNCCDeviceSignedFetch/g)||[]).length>=5,
    "all social fetch call sites must resolve to the restored signed-fetch bridge");
});

test("NCC social device signature uses the exact newline canonical format",()=>{
  const start=html.indexOf("async function signedSocialFetch");
  const end=html.indexOf("window.IRHCFNCCDeviceSignedFetch",start);
  const source=html.slice(start,end);
  assert.ok(source.includes('const canonical=[method,signedPath,timestamp,nonce,bodyHash].join("\\n");'));
});

test("card UI checks device enrollment before attempting card read or issue",()=>{
  const status=source.indexOf('call("/api/ncc/device/status")');
  const gate=source.indexOf("if(deviceStatus.bound!==true)");
  const read=source.indexOf('call("/api/ncc/card")');
  const issue=source.indexOf('call("/api/ncc/card/issue"');
  assert.ok(status>=0&&gate>status&&read>gate&&issue>read,
    "device status must be confirmed before any card read or issue request");
  assert.match(source,/Secure this phone/);
});
