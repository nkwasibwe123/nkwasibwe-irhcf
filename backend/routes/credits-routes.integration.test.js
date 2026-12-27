"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { createCreditsRouter } = require("./credits-routes");

async function withServer(router, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/credits", router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    await run("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
const auth = (req,res,next) => { req.user = { id: 12 }; next(); };

test("checkout and settlement remain disabled by default", async () => {
  const pool = { async query() { throw new Error("DB must not be touched while disabled"); } };
  await withServer(createCreditsRouter({ pool, authenticateToken: auth, env: {} }), async base => {
    const checkout = await fetch(base + "/api/credits/checkout", {
      method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": "test-key-00000000000001" },
      body: JSON.stringify({ amountMinor: 10000, currency: "RWF" })
    });
    assert.equal(checkout.status, 503);
    assert.equal((await checkout.json()).code, "CREDIT_CHECKOUT_DISABLED");
    const webhook = await fetch(base + "/api/credits/webhook/flutterwave", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({})
    });
    assert.equal(webhook.status, 503);
    assert.equal((await webhook.json()).code, "CREDIT_WEBHOOK_DISABLED");
  });
});

test("plan catalogue does not advertise unconfigured subscriptions", async () => {
  const pool = { async query() { return { rows: [] }; } };
  await withServer(createCreditsRouter({ pool, authenticateToken: auth, env: {} }), async base => {
    const response = await fetch(base + "/api/credits/plans");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.plans, []);
    assert.equal(body.subscriptionsEnabled, true);
    assert.equal(body.automaticRenewalAvailable, false);
  });
});
