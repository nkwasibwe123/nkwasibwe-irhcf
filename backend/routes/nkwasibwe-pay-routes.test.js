"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { createNkwasibwePayRouter } = require("./nkwasibwe-pay-routes");

async function withServer(router, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/payments/nkwasibwe-pay", router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    await run("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

const auth = (req, res, next) => { req.user = { id: 12 }; next(); };
const enabledEnv = { NODE_ENV: "test", IRHCF_PAY_SIMULATOR_ENABLED: "true" };

test("status clearly reports sandbox-only behavior", async () => {
  const pool = { async query() { return { rows: [] }; } };
  await withServer(createNkwasibwePayRouter({ pool, authenticateToken: auth, env: enabledEnv }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/status");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.mode, "sandbox");
    assert.equal(body.realPaymentsEnabled, false);
    assert.equal(body.payoutsEnabled, false);
  });
});

test("simulation requires explicit sandbox acknowledgement and idempotency", async () => {
  const pool = { async query() { throw new Error("must not write"); } };
  await withServer(createNkwasibwePayRouter({ pool, authenticateToken: auth, env: enabledEnv }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/simulate", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ amountMinor: 1000 })
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "SANDBOX_ACKNOWLEDGEMENT_REQUIRED");
  });
});

test("persists sandbox simulation with reconciled 80/20 allocation", async () => {
  let params;
  const pool = { async query(sql, values) {
    params = values;
    return { rows: [{ id: values[0], user_id: values[1], amount_minor: values[3], currency: values[4], outcome: values[5], developer_share_minor: values[6], service_fund_share_minor: values[7] }] };
  } };
  await withServer(createNkwasibwePayRouter({ pool, authenticateToken: auth, env: enabledEnv }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/simulate", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "nkwasibwe-pay-test-0001" },
      body: JSON.stringify({ sandboxAcknowledged: true, amountMinor: 10001, currency: "RWF", outcome: "success" })
    });
    const body = await response.json();
    assert.equal(response.status, 201);
    assert.equal(body.realMoneyMoved, false);
    assert.equal(Number(params[6]) + Number(params[7]), 10001);
    assert.equal(Number(body.simulation.developer_share_minor) + Number(body.simulation.service_fund_share_minor), 10001);
    assert.equal(JSON.parse(params[8]).noMoneyMovement, true);
  });
});

test("production cannot enable the simulator", async () => {
  const pool = { async query() { throw new Error("must not touch database"); } };
  await withServer(createNkwasibwePayRouter({ pool, authenticateToken: auth, env: { NODE_ENV: "production", IRHCF_PAY_SIMULATOR_ENABLED: "true" } }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/simulate", {
      method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": "nkwasibwe-pay-test-0002" },
      body: JSON.stringify({ sandboxAcknowledged: true, amountMinor: 1000 })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "PAY_SANDBOX_DISABLED");
  });
});


test("history is scoped to the authenticated user and paginated", async () => {
  let values;
  const pool = { async query(sql, params) { values = params; return { rows: [{ id: "sim-1", amount_minor: "500", currency: "RWF" }] }; } };
  await withServer(createNkwasibwePayRouter({ pool, authenticateToken: auth, env: enabledEnv }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/simulations?limit=10&offset=20");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(values, [12, 10, 20]);
    assert.equal(body.simulations[0].id, "sim-1");
    assert.equal(body.realMoneyMoved, false);
  });
});

test("simulation route enforces injected rate limits", async () => {
  const pool = { async query() { throw new Error("must not write when rate limited"); } };
  const limited = () => ({ allowed: false, retryAfter: 30 });
  await withServer(createNkwasibwePayRouter({ pool, authenticateToken: auth, checkRateLimit: limited, env: enabledEnv }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/simulate", {
      method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": "nkwasibwe-pay-test-0003" },
      body: JSON.stringify({ sandboxAcknowledged: true, amountMinor: 1000 })
    });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "30");
    assert.equal((await response.json()).code, "PAY_RATE_LIMITED");
  });
});

test("simulation detail cannot be read by a different user", async () => {
  let params;
  const pool = { async query(sql, values) { params = values; return { rows: [] }; } };
  await withServer(createNkwasibwePayRouter({ pool, authenticateToken: auth, env: enabledEnv }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/simulations/123e4567-e89b-12d3-a456-426614174000");
    assert.equal(response.status, 404);
    assert.deepEqual(params, ["123e4567-e89b-12d3-a456-426614174000", 12]);
    assert.equal((await response.json()).code, "SIMULATION_NOT_FOUND");
  });
});

test("idempotency key cannot be reused with different simulation details", async () => {
  const pool = { async query(sql, values) {
    if (sql.includes("INSERT INTO nkwasibwe_pay_simulations")) return { rows: [] };
    return { rows: [{ id: "existing-sim", amount_minor: "1000", currency: "RWF", outcome: "success" }] };
  } };
  await withServer(createNkwasibwePayRouter({ pool, authenticateToken: auth, env: enabledEnv }), async base => {
    const response = await fetch(base + "/api/payments/nkwasibwe-pay/simulate", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "nkwasibwe-pay-test-0004" },
      body: JSON.stringify({ sandboxAcknowledged: true, amountMinor: 2000, currency: "RWF", outcome: "success" })
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "IDEMPOTENCY_KEY_ALREADY_USED");
  });
});
