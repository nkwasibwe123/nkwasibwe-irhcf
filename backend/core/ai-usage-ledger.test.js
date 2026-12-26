"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parsePositiveRwf,
  calculateCostRwf,
  currentUtcPeriod
} = require("./ai-usage-ledger");

test("budget parsing rejects zero, negative, fractional and unsafe values", () => {
  assert.equal(parsePositiveRwf(0), null);
  assert.equal(parsePositiveRwf(-1), null);
  assert.equal(parsePositiveRwf(1.5), null);
  assert.equal(parsePositiveRwf(Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(parsePositiveRwf("2500"), 2500);
});

test("token cost uses explicit per-million RWF rates and rounds upward", () => {
  assert.equal(calculateCostRwf({
    promptTokens: 1000, completionTokens: 500,
    inputRwfPerMillion: 1000, outputRwfPerMillion: 2000
  }), 2);
});

test("cost calculation fails closed for missing or invalid pricing and usage", () => {
  assert.equal(calculateCostRwf({
    promptTokens: 100, completionTokens: 10,
    inputRwfPerMillion: undefined, outputRwfPerMillion: 100
  }), null);
  assert.equal(calculateCostRwf({
    promptTokens: -1, completionTokens: 10,
    inputRwfPerMillion: 100, outputRwfPerMillion: 100
  }), null);
});

test("monthly accounting periods are stable UTC calendar months", () => {
  assert.equal(currentUtcPeriod(new Date("2026-12-26T23:59:00-05:00")), "2026-12-01");
  assert.equal(currentUtcPeriod(new Date("2027-01-01T00:00:00Z")), "2027-01-01");
});

test("settlement refuses missing cost or token usage and retains the reservation", async () => {
  const { settleAiUsage } = require("./ai-usage-ledger");
  const statements = [];
  const pool = {
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql.includes("SELECT * FROM ai_usage_ledger")) {
            return { rows: [{ status: "reserved", reserved_rwf: "10", period_start: "2026-12-01" }] };
          }
          return { rows: [] };
        },
        release() {}
      };
    }
  };
  const result = await settleAiUsage(pool, {
    requestId: "missing-usage", promptTokens: 12, completionTokens: 3,
    actualRwf: null, usageKnown: true
  });
  assert.equal(result.blocked, true);
  assert.ok(statements.some((sql) => sql.includes("status='usage_unknown'")));
  assert.ok(!statements.some((sql) => sql.includes("reserved_rwf=GREATEST")));
});

test("settlement locks budget when actual cost exceeds reservation", async () => {
  const { settleAiUsage } = require("./ai-usage-ledger");
  const statements = [];
  const pool = {
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql.includes("SELECT * FROM ai_usage_ledger")) {
            return { rows: [{ status: "reserved", reserved_rwf: "5", period_start: "2026-12-01" }] };
          }
          return { rows: [] };
        },
        release() {}
      };
    }
  };
  const result = await settleAiUsage(pool, {
    requestId: "over-reserved", promptTokens: 100, completionTokens: 50,
    actualRwf: 8, usageKnown: true
  });
  assert.equal(result.blocked, true);
  assert.equal(result.reason, "actual_cost_exceeded_reservation_budget_locked");
  assert.ok(statements.some((sql) => sql.includes("spent_rwf=spent_rwf+$2")));
  assert.ok(!statements.some((sql) => sql.includes("reserved_rwf=GREATEST")));
});
