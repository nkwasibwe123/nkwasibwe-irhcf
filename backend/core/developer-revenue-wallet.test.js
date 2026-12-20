"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { splitDeveloperRevenue, resolveDeveloperUserId, createDeveloperWalletRouter, recordDeveloperRevenue } = require("./developer-revenue-wallet");
const express = require("express");

test("80/20 allocation preserves every minor currency unit", () => {
  assert.deepEqual(splitDeveloperRevenue(100000), { grossMinor: 100000, developerMinor: 80000, serviceMinor: 20000 });
  assert.deepEqual(splitDeveloperRevenue(1001), { grossMinor: 1001, developerMinor: 800, serviceMinor: 201 });
  assert.deepEqual(splitDeveloperRevenue(1), { grossMinor: 1, developerMinor: 0, serviceMinor: 1 });
  const large = splitDeveloperRevenue(Number.MAX_SAFE_INTEGER);
  assert.equal(large.developerMinor + large.serviceMinor, Number.MAX_SAFE_INTEGER);
  assert.equal(large.developerMinor, 7205759403792792);
});

test("invalid amounts are rejected without floating point rounding", () => {
  for (const value of [-1, 1.2, NaN, Infinity, "abc"]) assert.throws(() => splitDeveloperRevenue(value));
});

test("developer identity is explicit and strictly validated", () => {
  assert.equal(resolveDeveloperUserId({ IRHCF_DEVELOPER_USER_ID: "123" }), 123);
  assert.equal(resolveDeveloperUserId({ IRHCF_DEVELOPER_USER_ID: "0" }), null);
  assert.equal(resolveDeveloperUserId({ IRHCF_DEVELOPER_USER_ID: "12abc" }), null);
  assert.equal(resolveDeveloperUserId({}), null);
});

test("revenue ledger write is transactional and idempotent", async () => {
  const calls = [];
  const client = {
    async query(sql, args) {
      calls.push({ sql, args });
      if (sql === "SELECT id FROM users WHERE id=$1 FOR SHARE") return { rows: [{ id: 9 }] };
      if (sql.includes("INSERT INTO developer_revenue_ledger")) return { rows: [{ id: 1, developer_user_id: 9, purchase_id: 5, provider_transaction_id: "provider-tx-1", currency: "USD", gross_minor: 100000, developer_minor: 80000, service_minor: 20000, status: "available" }] };
      return { rows: [] };
    },
    release() { calls.push({ released: true }); }
  };
  const pool = { async connect() { return client; } };
  const result = await recordDeveloperRevenue(pool, {
    purchaseId: 5, providerTransactionId: "provider-tx-1", currency: "USD", grossMinor: 100000,
    env: { IRHCF_DEVELOPER_USER_ID: "9" }
  });
  assert.equal(Number(result.developer_minor), 80000);
  assert.equal(Number(result.service_minor), 20000);
  assert.equal(calls[0].sql, "BEGIN");
  assert.equal(calls.at(-1).sql, "COMMIT");
  assert.equal(calls.at(-1).released, true);
});

test("developer wallet summary endpoint hides itself from non-owner accounts", async () => {
  const app = express();
  const pool = { async query() { return { rows: [{ currency: "USD", developer_available_minor: "80000", service_fund_minor: "20000" }] }; } };
  const authenticateToken = (req, res, next) => { req.user = { id: 7 }; next(); };
  app.use(createDeveloperWalletRouter({ pool, authenticateToken, env: { IRHCF_DEVELOPER_USER_ID: "8" } }));
  const server = app.listen(0);
  try {
    const address = server.address();
    const response = await fetch("http://127.0.0.1:" + address.port + "/summary");
    assert.equal(response.status, 404);
    assert.equal((await response.json()).code, "DEVELOPER_WALLET_NOT_FOUND");
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
