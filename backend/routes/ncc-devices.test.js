"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createNccDeviceRouter } = require("./ncc-devices");

function response() {
  return { headers:{}, statusCode:200, setHeader(k,v){this.headers[k]=v;}, status(n){this.statusCode=n;return this;}, json(body){this.body=body;return this;} };
}
function handler(router, method, path) {
  const layer = router.stack.find(item => item.route?.path === path && item.route.methods[method]);
  assert.ok(layer, `Missing ${method.toUpperCase()} ${path}`);
  return layer.route.stack.at(-1).handle;
}
const auth = function auth(_req,_res,next){next();};

test("NCC device registration stores only a hash and returns one-time secret", async () => {
  const calls=[];
  const pool={async query(sql,params){calls.push({sql,params}); if(sql.includes("COUNT(*)")) return {rows:[{total:0}]}; return {rows:[]};}};
  const router=createNccDeviceRouter({pool,authenticateToken:auth});
  const res=response();
  await handler(router,"post","/devices")({user:{id:9},body:{deviceLabel:"Infinix Smart 10",platform:"android"}},res);
  assert.equal(res.statusCode,201);
  assert.equal(res.body.success,true);
  assert.match(res.body.device.id,/^[0-9a-f-]{36}$/i);
  assert.equal(res.body.deviceSecret.length,43);
  const insert=calls.find(x=>x.sql.includes("INSERT INTO ncc_devices"));
  assert.ok(insert);
  assert.equal(insert.params[1],9);
  assert.equal(insert.params[2],"Infinix Smart 10");
  assert.notEqual(insert.params[5],res.body.deviceSecret);
  assert.match(insert.params[5],/^[a-f0-9]{64}$/);
});

test("NCC device registration validates input and enforces active device limit", async () => {
  const pool={async query(sql){if(sql.includes("COUNT(*)")) return {rows:[{total:10}]}; return {rows:[]};}};
  const router=createNccDeviceRouter({pool,authenticateToken:auth});
  const invalid=response();
  await handler(router,"post","/devices")({user:{id:9},body:{platform:"android"}},invalid);
  assert.equal(invalid.statusCode,400);
  const limited=response();
  await handler(router,"post","/devices")({user:{id:9},body:{deviceLabel:"Phone",platform:"android"}},limited);
  assert.equal(limited.statusCode,409);
  assert.equal(limited.body.code,"NCC_DEVICE_LIMIT_REACHED");
});

test("NCC device revocation is scoped to the authenticated account", async () => {
  let params;
  const pool={async query(sql,p){params=p;return {rows:[{id:p[0]}]};}};
  const router=createNccDeviceRouter({pool,authenticateToken:auth});
  const id="123e4567-e89b-42d3-a456-426614174000";
  const res=response();
  await handler(router,"delete","/devices/:deviceId")({user:{id:12},params:{deviceId:id}},res);
  assert.equal(res.body.success,true);
  assert.deepEqual(params,[id,12]);
  assert.match(res.headers["Cache-Control"]||"","no-store|");
});
