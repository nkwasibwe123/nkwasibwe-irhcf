"use strict";

const { createNInternetDailyQuotaPolicy, DEFAULT_DAILY_TARGET_BYTES } = require("./n-internet-daily-quota-policy");

function createNInternetDailyQuotaLedger(pool, options = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool with query() and connect() is required.");
  }
  const policy = createNInternetDailyQuotaPolicy({
    dailyTargetBytes: options.dailyTargetBytes ?? DEFAULT_DAILY_TARGET_BYTES
  });
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS n_internet_daily_quota_batches (
            quota_date DATE PRIMARY KEY,
            capacity_source_id VARCHAR(128) NOT NULL,
            verified_capacity_bytes BIGINT NOT NULL CHECK (verified_capacity_bytes >= 0),
            target_bytes BIGINT NOT NULL CHECK (target_bytes > 0),
            account_count INTEGER NOT NULL CHECK (account_count >= 0),
            allocated_bytes BIGINT NOT NULL CHECK (allocated_bytes >= 0),
            provider_metering_verified BOOLEAN NOT NULL CHECK (provider_metering_verified = TRUE),
            state TEXT NOT NULL CHECK (state IN ('planned_full','planned_partial','no_capacity')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
        await pool.query(`
          CREATE TABLE IF NOT EXISTS n_internet_daily_quota_allocations (
            quota_date DATE NOT NULL REFERENCES n_internet_daily_quota_batches(quota_date) ON DELETE RESTRICT,
            account_id VARCHAR(128) NOT NULL,
            target_bytes BIGINT NOT NULL CHECK (target_bytes > 0),
            allocated_bytes BIGINT NOT NULL CHECK (allocated_bytes >= 0),
            consumed_bytes BIGINT NOT NULL DEFAULT 0 CHECK (consumed_bytes >= 0 AND consumed_bytes <= allocated_bytes),
            state TEXT NOT NULL DEFAULT 'planned' CHECK (state IN ('planned','active','exhausted','revoked')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (quota_date, account_id)
          )
        `);
        await pool.query("CREATE INDEX IF NOT EXISTS idx_n_internet_quota_account_date ON n_internet_daily_quota_allocations(account_id,quota_date DESC)");
      })().catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    return schemaPromise;
  }

  function normalizeRow(row) {
    return {
      date: String(row.quota_date).slice(0, 10),
      accountId: row.account_id,
      targetBytes: Number(row.target_bytes),
      allocatedBytes: Number(row.allocated_bytes),
      consumedBytes: Number(row.consumed_bytes),
      remainingBytes: Number(row.allocated_bytes) - Number(row.consumed_bytes),
      state: row.state,
      grantActive: row.state === "active"
    };
  }

  async function recordVerifiedDailyPlan(input = {}) {
    if (input.providerMeteringVerified !== true) {
      throw Object.assign(new Error("Verified provider metering is required before a daily quota plan can be persisted."), {
        code: "N_INTERNET_PROVIDER_METERING_UNVERIFIED"
      });
    }
    const capacitySourceId = String(input.capacitySourceId || "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(capacitySourceId)) {
      throw new TypeError("A verified capacitySourceId is required.");
    }
    const plan = policy.plan({
      accountIds: input.accountIds,
      date: input.date,
      providerMeteringVerified: true,
      availableBytes: input.availableBytes
    });
    if (plan.allocations.length === 0) {
      throw new RangeError("At least one account is required to persist a daily quota plan.");
    }
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`n-internet-daily-quota:${plan.date}`]);
      const existing = await client.query(
        "SELECT quota_date,capacity_source_id,verified_capacity_bytes,target_bytes,account_count,allocated_bytes,state FROM n_internet_daily_quota_batches WHERE quota_date=$1 FOR UPDATE",
        [plan.date]
      );
      if (existing.rows?.[0]) {
        const prior = existing.rows[0];
        await client.query("COMMIT");
        return Object.freeze({
          created: false,
          idempotent: true,
          date: String(prior.quota_date).slice(0, 10),
          capacitySourceId: prior.capacity_source_id,
          verifiedCapacityBytes: Number(prior.verified_capacity_bytes),
          targetBytes: Number(prior.target_bytes),
          accountCount: Number(prior.account_count),
          allocatedBytes: Number(prior.allocated_bytes),
          state: prior.state
        });
      }

      const batchState = plan.allocatedBytes === 0 ? "no_capacity" :
        plan.state === "ALL_ACCOUNTS_FULL_TARGET_PLANNED" ? "planned_full" : "planned_partial";
      await client.query(
        "INSERT INTO n_internet_daily_quota_batches(quota_date,capacity_source_id,verified_capacity_bytes,target_bytes,account_count,allocated_bytes,provider_metering_verified,state) VALUES($1,$2,$3,$4,$5,$6,TRUE,$7)",
        [plan.date,capacitySourceId,String(plan.verifiedPoolBytes),String(plan.dailyTargetBytes),plan.allocations.length,String(plan.allocatedBytes),batchState]
      );
      for (const allocation of plan.allocations) {
        await client.query(
          "INSERT INTO n_internet_daily_quota_allocations(quota_date,account_id,target_bytes,allocated_bytes) VALUES($1,$2,$3,$4)",
          [plan.date,allocation.accountId,String(allocation.targetBytes),String(allocation.allocatedBytes)]
        );
      }
      await client.query("COMMIT");
      return Object.freeze({
        created: true,
        idempotent: false,
        date: plan.date,
        capacitySourceId,
        verifiedCapacityBytes: plan.verifiedPoolBytes,
        targetBytes: plan.dailyTargetBytes,
        accountCount: plan.allocations.length,
        allocatedBytes: plan.allocatedBytes,
        state: batchState
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function getAccountDailyQuota(accountId, date) {
    const id = String(accountId || "").trim();
    if (!id || id.length > 128) throw new TypeError("A valid accountId is required.");
    const normalizedDate = date || new Date().toISOString().slice(0, 10);
    const plan = policy.plan({ accountIds: [], date: normalizedDate, providerMeteringVerified: false, availableBytes: 0 });
    await ensureSchema();
    const result = await pool.query(
      "SELECT quota_date,account_id,target_bytes,allocated_bytes,consumed_bytes,state FROM n_internet_daily_quota_allocations WHERE account_id=$1 AND quota_date=$2",
      [id,plan.date]
    );
    if (!result.rows?.[0]) {
      return Object.freeze({
        date: plan.date,
        targetBytes: plan.dailyTargetBytes,
        allocatedBytes: 0,
        consumedBytes: 0,
        remainingBytes: 0,
        state: "not_planned",
        grantActive: false
      });
    }
    return Object.freeze(normalizeRow(result.rows[0]));
  }

  async function getStatus() {
    await ensureSchema();
    const result = await pool.query(`
      SELECT COUNT(*)::bigint AS batch_count,
        COALESCE(SUM(account_count),0)::bigint AS planned_accounts,
        COALESCE(SUM(verified_capacity_bytes),0)::numeric AS verified_capacity_bytes,
        COALESCE(SUM(allocated_bytes),0)::numeric AS allocated_bytes,
        MAX(quota_date)::text AS latest_quota_date
      FROM n_internet_daily_quota_batches
    `);
    const row = result.rows?.[0] || {};
    return Object.freeze({
      batchCount: Number(row.batch_count || 0),
      plannedAccounts: Number(row.planned_accounts || 0),
      verifiedCapacityBytes: Number(row.verified_capacity_bytes || 0),
      allocatedBytes: Number(row.allocated_bytes || 0),
      latestQuotaDate: row.latest_quota_date || null,
      grantActivationEnabled: false,
      usageMeteringEnabled: false,
      note: "Persisted quota plans are accounting reservations only. They do not activate access or prove delivered internet data."
    });
  }

  return Object.freeze({ ensureSchema, recordVerifiedDailyPlan, getAccountDailyQuota, getStatus });
}

module.exports = { createNInternetDailyQuotaLedger };
