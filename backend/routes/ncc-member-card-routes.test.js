"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { createNccMemberCardRouter } = require("./ncc-member-card-routes");

async function withServer(router, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/payments/nkwasibwe-pay", router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await run("http://127.0.0.1:" + server.address().port); }
  finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

const auth = (req, res, next) => { req.user = { id: 12 }; next(); };

test("NCC issue requires explicit free membership confirmation", async () => {
  const pool = { async query() { throw new Error("database must not be touched"); } };
  await withServer(createNccMemberCardRouter({ pool, authenticateToken: auth }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/ncc/card/issue", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({})
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "NCC_CARD_CONFIRMATION_REQUIRED");
  });
});

test("NCC member number is ten digits, starts with 250, and is not a payment card", async () => {
  let insertedValues;
  const pool = { async query(sql, values) {
    if (sql.includes("INSERT INTO ncc_member_cards")) {
      insertedValues = values;
      return { rows: [{ member_number: values[2], status: "active", issued_at: "2026-12-30T00:00:00.000Z" }] };
    }
    if (sql.includes("SELECT name FROM users")) return { rows: [{ name: "Test Member" }] };
    throw new Error("unexpected query");
  } };
  await withServer(createNccMemberCardRouter({ pool, authenticateToken: auth }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/ncc/card/issue", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmFreeMemberCard: true })
    });
    const body = await response.json();
    assert.equal(response.status, 201);
    assert.match(body.card.memberNumber, /^250\d{7}$/);
    assert.equal(body.card.memberNumber.length, 10);
    assert.equal(body.card.cardholderName, "Test Member");
    assert.equal(body.card.memberSinceYear, 2026);
    assert.equal(body.card.paymentCard, false);
    assert.equal(body.card.realPaymentsEnabled, false);
    assert.equal(insertedValues[1], 12);
  });
});

test("NCC returns existing card instead of allocating a second number", async () => {
  const pool = { async query(sql) {
    if (sql.includes("INSERT INTO ncc_member_cards")) return { rows: [] };
    if (sql.includes("FROM ncc_member_cards")) return { rows: [{
      member_number: "2501234567", status: "active",
      issued_at: "2026-12-30T00:00:00.000Z", cardholder_name: "Test Member"
    }] };
    throw new Error("unexpected query");
  } };
  await withServer(createNccMemberCardRouter({ pool, authenticateToken: auth }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/ncc/card/issue", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmFreeMemberCard: true })
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.alreadyIssued, true);
    assert.equal(body.card.memberNumber, "2501234567");
  });
});

test("NCC card lookup is scoped to the authenticated user", async () => {
  let values;
  const pool = { async query(sql, params) { values = params; return { rows: [] }; } };
  await withServer(createNccMemberCardRouter({ pool, authenticateToken: auth }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/ncc/card");
    assert.equal(response.status, 404);
    assert.deepEqual(values, [12]);
    assert.equal((await response.json()).code, "NCC_CARD_NOT_ISSUED");
  });
});
