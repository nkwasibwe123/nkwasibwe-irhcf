"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { createPremiumQuote, createFlutterwaveRouter } = require("./flutterwave-routes");

async function withServer(router, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/payments/flutterwave", router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    await run("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

const auth = (req, res, next) => {
  req.user = { id: 12, email: "customer@example.test", name: "Test Customer" };
  next();
};

const env = {
  FLW_TEST_SECRET_KEY: "FLWSECK_TEST-example",
  FLW_TEST_SECRET_HASH: "test-webhook-secret",
  FLW_TEST_SUBACCOUNT_ID: "RS_TEST_SUBACCOUNT",
  FLW_TEST_REDIRECT_URL: "https://example.test/payment/return"
};

test("internal premium quote uses five-times pricing and exact 80/20 allocation", async () => {
  let values;
  const pool = {
    async query(sql, params) {
      values = params;
      return { rows: [{ id: params[0], user_id: params[1], total_price_minor: params[5] }] };
    }
  };
  const quote = await createPremiumQuote(pool, { userId: 12, taskId: 99, serviceCostMinor: 1000 });
  assert.equal(quote.total_price_minor, 5000);
  assert.equal(values[6], 4000);
  assert.equal(values[7], 1000);
});

test("checkout refuses to proceed without test credentials before touching the database", async () => {
  const pool = { async query() { throw new Error("database must not be touched"); } };
  await withServer(createFlutterwaveRouter({ pool, authenticateToken: auth, env: {} }), async base => {
    const response = await fetch(base + "/api/payments/flutterwave/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "irhcf-idempotency-0001" },
      body: JSON.stringify({ quoteId: "quote-123", confirmQuote: true, confirmedAmount: 5000 })
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "FLUTTERWAVE_CONFIG_REQUIRED");
  });
});

test("checkout refuses to replay an idempotency key for a different quote", async () => {
  const statements = [];
  const pool = {
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.includes("FROM premium_task_quotes")) {
        return { rows: [{ id: "quote-123", user_id: 12, currency: "RWF", total_price_minor: 5000 }] };
      }
      if (sql.includes("FROM financial_transactions")) {
        return { rows: [{ id: 55, metadata: { quoteId: "another-quote", checkoutUrl: "https://checkout.flutterwave.com/other" } }] };
      }
      return { rows: [] };
    }
  };
  await withServer(createFlutterwaveRouter({ pool, authenticateToken: auth, env }), async base => {
    const response = await fetch(base + "/api/payments/flutterwave/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "irhcf-idempotency-0003" },
      body: JSON.stringify({ quoteId: "quote-123", confirmQuote: true, confirmedAmount: 5000 })
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "IDEMPOTENCY_KEY_ALREADY_USED");
    assert.equal(statements.some(item => item.sql.includes("UPDATE premium_task_quotes")), false);
  });
});

test("checkout restores quote state if idempotent transaction insert loses a race", async () => {
  const statements = [];
  const pool = {
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.includes("FROM premium_task_quotes")) {
        return { rows: [{ id: "quote-123", user_id: 12, currency: "RWF", total_price_minor: 5000 }] };
      }
      if (sql.includes("FROM financial_transactions")) return { rows: [] };
      if (sql.includes("UPDATE premium_task_quotes")) return { rows: [{ id: "quote-123" }] };
      if (sql.includes("INSERT INTO financial_transactions")) return { rows: [] };
      return { rows: [] };
    }
  };
  await withServer(createFlutterwaveRouter({ pool, authenticateToken: auth, env }), async base => {
    const response = await fetch(base + "/api/payments/flutterwave/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "irhcf-idempotency-0004" },
      body: JSON.stringify({ quoteId: "quote-123", confirmQuote: true, confirmedAmount: 5000 })
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "CHECKOUT_ALREADY_PROCESSING");
    const rollback = statements.find(item => item.sql.includes("UPDATE premium_task_quotes") && item.sql.includes("status='quoted'"));
    assert.ok(rollback);
  });
});

test("checkout loads server-side quote and sends the expected test split", async () => {
  const statements = [];
  const pool = {
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.includes("FROM premium_task_quotes")) {
        return { rows: [{
          id: "quote-123", user_id: 12, currency: "RWF",
          total_price_minor: 5000, service_cost_minor: 1000,
          developer_share_minor: 4000, service_fund_share_minor: 1000
        }] };
      }
      if (sql.includes("FROM financial_transactions")) return { rows: [] };
      if (sql.includes("UPDATE premium_task_quotes")) return { rows: [{ id: "quote-123" }] };
      if (sql.includes("INSERT INTO financial_transactions")) {
        return { rows: [{ id: 44 }] };
      }
      return { rows: [] };
    }
  };
  let sentBody;
  const fetchImpl = async (url, options) => {
    sentBody = JSON.parse(options.body);
    return {
      ok: true,
      async json() { return { status: "success", data: { link: "https://checkout.flutterwave.com/test-link" } }; }
    };
  };

  await withServer(createFlutterwaveRouter({ pool, authenticateToken: auth, env, fetchImpl }), async base => {
    const response = await fetch(base + "/api/payments/flutterwave/checkout", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "irhcf-idempotency-0002" },
      body: JSON.stringify({ quoteId: "quote-123", confirmQuote: true, confirmedAmount: 5000 })
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.amount, 5000);
    assert.equal(body.allocation.developerShare, 4000);
    assert.equal(body.allocation.serviceFundShare, 1000);
    assert.equal(body.mode, "test");
    assert.deepEqual(sentBody.subaccounts, [{ id: env.FLW_TEST_SUBACCOUNT_ID }]);
    assert.equal(sentBody.amount, 5000);
    assert.ok(statements.some(item => item.sql.includes("UPDATE financial_transactions")));
  });
});
