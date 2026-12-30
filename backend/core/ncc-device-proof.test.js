"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  createNccDeviceProofMiddleware, canonicalRequest, verifyDeviceRequestSignature, requestBodyHash
} = require("./ncc-device-proof");

function signed(pair, options = {}) {
  const timestamp = String(options.timestamp ?? Date.now());
  const nonce = options.nonce ?? crypto.randomBytes(24).toString("base64url");
  const method = options.method ?? "POST";
  const path = options.path ?? "/api/payments/nkwasibwe-pay/ncc/card";
  const bodyHash = options.bodyHash ?? crypto.createHash("sha256").update(options.body ?? "", "utf8").digest("hex");
  const message = canonicalRequest({ method, path, timestamp, nonce, bodyHash });
  const signature = crypto.sign("sha256", Buffer.from(message), {
    key: pair.privateKey, dsaEncoding: "ieee-p1363"
  }).toString("base64url");
  return { timestamp, nonce, method, path, bodyHash, signature };
}

function response() {
  const state = { statusCode: 200, body: null, headers: {} };
  return { state, status(code) { state.statusCode=code; return this; }, json(value) { state.body=value; return this; }, setHeader(k,v) { state.headers[k]=v; } };
}

test("accepts only a valid, fresh P-256 signature bound to path and body", () => {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKeyJwk = pair.publicKey.export({ format: "jwk" });
  const proof = signed(pair, { body: JSON.stringify({ amount: 10 }) });
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk, ...proof }), true);
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk, ...proof, path: proof.path + "?changed=1" }), false);
  const changedBodyHash = crypto.createHash("sha256").update(JSON.stringify({ amount: 11 })).digest("hex");
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk, ...proof, bodyHash: changedBodyHash }), false);
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk, ...proof, timestamp: String(Date.now()-600000) }), false);
});

test("hashes the parsed JSON body deterministically when rawBody is unavailable", () => {
  const req = { body: { confirmFreeCard: true, sexCode: "7" } };
  assert.equal(requestBodyHash(req), crypto.createHash("sha256").update(JSON.stringify(req.body)).digest("hex"));
});

test("rejects malformed signatures, nonces and invalid public keys", () => {
  assert.equal(verifyDeviceRequestSignature({ publicKeyJwk: {}, method: "GET", path: "/", timestamp: Date.now(), nonce: "bad", bodyHash: "0".repeat(64), signature: "bad" }), false);
});

test("middleware fails closed without authenticated user", async () => {
  const middleware = createNccDeviceProofMiddleware({ pool: { async query() { throw new Error("must not query"); } } });
  const res = response();
  await middleware({ user: null, get: () => "" }, res, () => assert.fail("next must not run"));
  assert.equal(res.state.statusCode,401);
  assert.equal(res.state.body.code,"NCC_AUTH_REQUIRED");
});

test("middleware rejects invalid device signatures and never calls next", async () => {
  const middleware = createNccDeviceProofMiddleware({ pool: { async query() { return { rows: [{ device_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",status:"active",public_key_jwk:{} }] }; } } });
  const headers = { "X-NCC-Device-ID":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","X-NCC-Timestamp":String(Date.now()),"X-NCC-Nonce":crypto.randomBytes(24).toString("base64url"),"X-NCC-Signature":crypto.randomBytes(64).toString("base64url") };
  const res = response();
  await middleware({ user:{id:1},method:"GET",originalUrl:"/api/test",get:name=>headers[name]||"" },res,()=>assert.fail("next must not run"));
  assert.equal(res.state.statusCode,401);
  assert.equal(res.state.body.code,"NCC_DEVICE_PROOF_INVALID");
});

test("stores nonce after proof validation and rejects replay atomically", async () => {
  const pair=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const publicKeyJwk=pair.publicKey.export({format:"jwk"});
  const proof=signed(pair,{body:"{}"});
  let nonceUsed=false;const calls=[];
  const pool={async query(sql,params){calls.push(sql);
    if(/SELECT device_id,status,public_key_jwk/.test(sql))return{rows:[{device_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",status:"active",public_key_jwk:publicKeyJwk}]};
    if(/INSERT INTO ncc_device_request_nonces/.test(sql)){if(nonceUsed)return{rows:[]};nonceUsed=true;return{rows:[{nonce_hash:"ok"}]};}
    throw new Error("unexpected query");
  }};
  const middleware=createNccDeviceProofMiddleware({pool});
  const headers={"X-NCC-Device-ID":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","X-NCC-Timestamp":proof.timestamp,"X-NCC-Nonce":proof.nonce,"X-NCC-Signature":proof.signature};
  const req={user:{id:1},method:proof.method,originalUrl:proof.path,body:{},get:name=>headers[name]||""};
  const first=response();let nextCount=0;await middleware(req,first,()=>{nextCount++;});assert.equal(nextCount,1);
  const second=response();await middleware(req,second,()=>{nextCount++;});
  assert.equal(second.state.statusCode,409);assert.equal(second.state.body.code,"NCC_DEVICE_REQUEST_REPLAYED");assert.equal(nextCount,1);assert.equal(calls.length,4);
});

test("revoked binding cannot fall through to unbound bootstrap", async () => {
  const middleware=createNccDeviceProofMiddleware({allowUnboundForBootstrap:true,pool:{async query(){return{rows:[{device_id:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",status:"revoked",public_key_jwk:{}}]};}}});
  const res=response();
  await middleware({user:{id:1},get:name=>name==="X-NCC-Device-ID"?"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa":""},res,()=>assert.fail("revoked binding must not pass"));
  assert.equal(res.state.statusCode,401);
});

test("bootstrap passes only when no device binding exists and no device id is supplied", async () => {
  const middleware=createNccDeviceProofMiddleware({allowUnboundForBootstrap:true,pool:{async query(){return{rows:[]};}}});
  const res=response();let called=false;
  await middleware({user:{id:1},get:()=>""},res,()=>{called=true;});
  assert.equal(called,true);assert.equal(res.state.headers["Cache-Control"],"no-store");
});

test("database failure is fail-closed", async () => {
  const middleware=createNccDeviceProofMiddleware({pool:{async query(){throw new Error("offline");}}});
  const res=response();
  await middleware({user:{id:1},get:()=>""},res,()=>assert.fail("must fail closed"));
  assert.equal(res.state.statusCode,503);assert.equal(res.state.body.code,"NCC_DEVICE_PROOF_UNAVAILABLE");
});
