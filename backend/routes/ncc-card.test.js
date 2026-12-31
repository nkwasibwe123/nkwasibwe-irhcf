"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createNccCardRouter } = require("./ncc-card");
test("NCC card endpoint requires an authenticated IRHCF account", () => {
  const router = createNccCardRouter({ pool: { query: async () => ({ rows: [] }) }, authenticateToken: function auth(_req,_res,next){next();} });
  const layer = router.stack.find(item => item.route?.path === "/card");
  assert.ok(layer);
  assert.equal(layer.route.stack[0].handle.name, "auth");
});
test("NCC issues one free member card per account and does not represent a payment card", async () => {
  const calls = [];
  const pool = { async query(sql, params) {
    calls.push({ sql, params });
    if (sql.includes("SELECT c.id,c.card_number")) return { rows: [{ card_number:"NCC-0123456789",holder_name:"Test Member",issued_at:"2026-12-30T00:00:00Z",expires_at:"2031-12-30T00:00:00Z",status:"active" }] };
    return { rows: [] };
  }};
  const router = createNccCardRouter({ pool, authenticateToken: function auth(_req,_res,next){next();} });
  const handler = router.stack.find(item => item.route?.path === "/card").route.stack[1].handle;
  const response = { headers:{}, setHeader(k,v){this.headers[k]=v;}, statusCode:200, status(n){this.statusCode=n;return this;}, json(body){this.body=body;return this;} };
  await handler({ user:{id:7} },response);
  assert.equal(response.statusCode,200);
  assert.equal(response.body.success,true);
  assert.equal(response.body.card.cardNumber,"NCC-0123456789");
  assert.equal(response.body.card.cardType,"FREE MEMBER CARD");
  assert.equal(response.body.card.isPaymentCard,false);
  assert.equal(response.body.card.status,"active");
  assert.match(calls.find(x=>x.sql.includes("INSERT INTO ncc_cards")).sql,/ON CONFLICT \(user_id\) DO NOTHING/);
  assert.match(calls.find(x=>x.sql.includes("INSERT INTO ncc_cards")).sql,/INTERVAL '5 years'/);
  assert.match(response.body.serviceNotice,/not activated by this card alone/);
  assert.equal(response.body.nInternet.state,"awaiting_gateway");
  assert.equal(response.body.nInternet.gatewayState,"not_configured");
  assert.equal(response.body.nInternet.accessEnabled,false);
  assert.equal(response.body.nInternet.dailyQuotaBytes,0);
  const linked = calls.find(x=>x.sql.includes("INSERT INTO n_internet_accounts"));
  assert.ok(linked);
  assert.match(linked.sql,/ON CONFLICT \(user_id\) DO UPDATE/);
  assert.match(linked.sql,/FALSE,0/);
});
test("NCC card response is private and no-store", async () => {
  const pool = { async query(sql) { return sql.includes("SELECT c.card_number") ? { rows:[{card_number:"NCC-0123456789",holder_name:"Member",issued_at:new Date(),expires_at:new Date(),status:"active"}] } : { rows:[] }; } };
  const router = createNccCardRouter({ pool, authenticateToken: function auth(_req,_res,next){next();} });
  const handler = router.stack.find(item=>item.route?.path==="/card").route.stack[1].handle;
  const response = {headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
  await handler({user:{id:1}},response);
  assert.equal(response.headers["Cache-Control"],"no-store");
});

test("NCC provisioning never grants quota or enables internet before gateway verification", async () => {
  const calls = [];
  const pool = { async query(sql) {
    calls.push(sql);
    if (sql.includes("SELECT c.id")) return { rows:[{id:"card-uuid",card_number:"NCC-ABCDEF1234",holder_name:"Member",issued_at:new Date(),expires_at:new Date(),status:"active"}] };
    if (sql.includes("INSERT INTO n_internet_accounts")) return { rows:[{id:"network-uuid",state:"awaiting_gateway",gateway_state:"not_configured",access_enabled:false,daily_quota_bytes:"0"}] };
    return { rows:[] };
  }};
  const router = createNccCardRouter({ pool, authenticateToken: function auth(_req,_res,next){next();} });
  const handler = router.stack.find(item=>item.route?.path==="/card").route.stack[1].handle;
  const response = {setHeader(){},status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
  await handler({user:{id:8}},response);
  assert.equal(response.body.nInternet.accountId,"network-uuid");
  assert.equal(response.body.nInternet.accessEnabled,false);
  assert.equal(response.body.nInternet.dailyQuotaBytes,0);
  assert.equal(calls.some(sql=>/daily_quota_bytes\s*=\s*[1-9]/i.test(sql)),false);
});
