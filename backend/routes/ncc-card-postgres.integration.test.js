"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { ensureNccCardSchema } = require("./ncc-card-routes");

const connectionString = process.env.NCC_POSTGRES_URL;

test("PostgreSQL issues NCC cards transactionally, backfills accounts, and preserves legacy cards",
  { skip: !connectionString && "NCC_POSTGRES_URL is not configured" },
  async () => {
    const pool = new Pool({ connectionString, max: 1 });
    const client = await pool.connect();
    const schema = "ncc_it_" + crypto.randomUUID().replace(/-/g, "");
    try {
      await client.query('CREATE SCHEMA "' + schema + '"');
      await client.query('SET search_path TO "' + schema + '"');
      await client.query(`
        CREATE TABLE users (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE ncc_device_bindings (
          device_id UUID PRIMARY KEY,
          user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          status TEXT NOT NULL,
          public_key_jwk JSONB NOT NULL
        );
        CREATE TABLE ncc_member_cards (
          id UUID PRIMARY KEY,
          user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          member_number VARCHAR(10) NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'active',
          issued_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          valid_until TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '5 years'),
          sex_code CHAR(1) NOT NULL,
          sex_code_public_consent BOOLEAN NOT NULL DEFAULT FALSE,
          CONSTRAINT ncc_member_cards_member_number_format
            CHECK (member_number ~ '^OLD'),
          CONSTRAINT ncc_member_cards_sex_code_public_consent_check
            CHECK (sex_code_public_consent = TRUE)
        );
        INSERT INTO users(name,email,password_hash)
          VALUES ('Legacy Account','legacy@example.test','test-hash');
        INSERT INTO ncc_member_cards(id,user_id,member_number,sex_code,sex_code_public_consent)
          VALUES(gen_random_uuid(),1,'OLD0000001','X',TRUE);
        INSERT INTO users(name,email,password_hash)
          VALUES ('Preexisting Account Without Card','backfill@example.test','test-hash');
      `);

      await ensureNccCardSchema({ query: client.query.bind(client) });

      const legacy = await client.query(
        "SELECT member_number,status,sex_code,sex_code_public_consent FROM ncc_member_cards WHERE user_id=1"
      );
      assert.equal(legacy.rows[0].member_number, "OLD0000001");
      assert.equal(legacy.rows[0].sex_code, "X");
      assert.equal(legacy.rows[0].sex_code_public_consent, true);
      await client.query("UPDATE ncc_member_cards SET status='suspended' WHERE user_id=1");

      const backfilled = await client.query(
        "SELECT member_number FROM ncc_member_cards WHERE user_id=2"
      );
      assert.equal(backfilled.rows.length, 1, "existing account without a card is backfilled");
      assert.match(backfilled.rows[0].member_number, /^250[0-9]{7}$/);
      const backfilledPrivacy = await client.query(
        "SELECT sex_code,sex_code_public_consent FROM ncc_member_cards WHERE user_id=2"
      );
      assert.equal(backfilledPrivacy.rows[0].sex_code, null);
      assert.equal(backfilledPrivacy.rows[0].sex_code_public_consent, null);

      const newUser = await client.query(
        "INSERT INTO users(name,email,password_hash) VALUES ('New Account','new@example.test','test-hash') RETURNING id"
      );
      const newUserId = newUser.rows[0].id;
      const issued = await client.query(
        "SELECT member_number FROM ncc_member_cards WHERE user_id=$1", [newUserId]
      );
      assert.equal(issued.rows.length, 1);
      assert.match(issued.rows[0].member_number, /^250[0-9]{7}$/);
      const newPrivacy = await client.query(
        "SELECT sex_code,sex_code_public_consent FROM ncc_member_cards WHERE user_id=$1", [newUserId]
      );
      assert.equal(newPrivacy.rows[0].sex_code, null);
      assert.equal(newPrivacy.rows[0].sex_code_public_consent, null);

      await client.query("SELECT ncc_issue_member_card($1)", [newUserId]);
      const count = await client.query("SELECT COUNT(*)::int AS count FROM ncc_member_cards");
      assert.equal(count.rows[0].count, 3);

      await assert.rejects(
        client.query("UPDATE ncc_member_cards SET member_number='BAD0000001' WHERE user_id=$1", [newUserId]),
        /NCC member number must use/
      );
      const unique = await client.query(
        "SELECT COUNT(DISTINCT member_number)::int AS count FROM ncc_member_cards"
      );
      assert.equal(unique.rows[0].count, 3);

      await client.query("BEGIN");
      await client.query(
        "INSERT INTO users(name,email,password_hash) VALUES ('Rolled Back Account','rollback@example.test','test-hash')"
      );
      const transactional = await client.query(
        "SELECT COUNT(*)::int AS count FROM ncc_member_cards WHERE user_id=4"
      );
      assert.equal(transactional.rows[0].count, 1);
      await client.query("ROLLBACK");
      const rolledBack = await client.query(
        "SELECT COUNT(*)::int AS count FROM users WHERE id=4"
      );
      assert.equal(rolledBack.rows[0].count, 0);
    } finally {
      try {
        await client.query("RESET search_path");
        await client.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
      } finally {
        client.release();
        await pool.end();
      }
    }
  }
);
