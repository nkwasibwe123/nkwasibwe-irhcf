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
    if (sql.includes("SELECT c.card_number")) return { rows: [{ card_number:"2501234567",holder_name:"Test Member",issued_at:"2026-12-30T00:00:00Z",expires_at:"2031-12-30T00:00:00Z",status:"active" }] };
    return { rows: [] };
  }};
  const router = createNccCardRouter({ pool, authenticateToken: function auth(_req,_res,next){next();} });
  const handler = router.stack.find(item => item.route?.path === "/card").route.stack[1].handle;
  const response = { headers:{}, setHeader(k,v){this.headers[k]=v;}, statusCode:200, status(n){this.statusCode=n;return this;}, json(body){this.body=body;return this;} };
  await handler({ user:{id:7} },response);
  assert.equal(response.statusCode,200);
  assert.equal(response.body.success,true);
  assert.equal(response.body.card.cardNumber,"2501234567");
  assert.match(response.body.card.cardNumber,/^250[0-9]{7}$/);
  const insert = calls.find(x=>x.sql.includes("INSERT INTO ncc_cards"));
  assert.match(insert.params[2],/^250[0-9]{7}$/);
  assert.equal(response.body.card.cardType,"FREE MEMBER CARD");
  assert.equal(response.body.card.isPaymentCard,false);
  assert.equal(response.body.card.status,"active");
  assert.match(calls.find(x=>x.sql.includes("INSERT INTO ncc_cards")).sql,/ON CONFLICT \(user_id\) DO NOTHING/);
  assert.match(calls.find(x=>x.sql.includes("INSERT INTO ncc_cards")).sql,/INTERVAL '5 years'/);
  assert.match(response.body.serviceNotice,/not activated by this card alone/);
});
test("NCC card response is private and no-store", async () => {
  const pool = { async query(sql) { return sql.includes("SELECT c.card_number") ? { rows:[{card_number:"2501234567",holder_name:"Member",issued_at:new Date(),expires_at:new Date(),status:"active"}] } : { rows:[] }; } };
  const router = createNccCardRouter({ pool, authenticateToken: function auth(_req,_res,next){next();} });
  const handler = router.stack.find(item=>item.route?.path==="/card").route.stack[1].handle;
  const response = {headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
  await handler({user:{id:1}},response);
  assert.equal(response.headers["Cache-Control"],"no-store");
});
