"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Pool } = require("pg");

const connectionString = process.env.IRHCF_TEST_DATABASE_URL;

test("General Chat user and assistant turns survive a PostgreSQL connection restart", {
  skip: !connectionString && "IRHCF_TEST_DATABASE_URL is required for the PostgreSQL integration test"
}, async () => {
  const sessionId = crypto.randomUUID();
  const userId = 2147483000;
  const userContent = "integration test: user message";
  const assistantContent = "integration test: safe provider failure response";
  const setupPool = new Pool({ connectionString });
  let conversationId;

  try {
    // These are the same columns used by backend/db/schema.js and the
    // INSERT/UPDATE/SELECT statements used by backend/server.js.
    await setupPool.query(`
      CREATE TABLE IF NOT EXISTS conversations (
        id SERIAL PRIMARY KEY,
        user_id INTEGER,
        session_id TEXT UNIQUE NOT NULL,
        title TEXT DEFAULT 'New conversation',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await setupPool.query(`
      CREATE TABLE IF NOT EXISTS messages (
        id SERIAL PRIMARY KEY,
        conversation_id INTEGER,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata JSONB DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const created = await setupPool.query(
      `INSERT INTO conversations (user_id, session_id, title)
       VALUES ($1, $2, $3)
       RETURNING id, user_id, session_id`,
      [userId, sessionId, "General Chat integration test"]
    );
    conversationId = created.rows[0].id;

    // Mirror persistAgentMessage() in backend/server.js for both roles.
    for (const [role, content] of [
      ["user", userContent],
      ["assistant", assistantContent]
    ]) {
      await setupPool.query(
        `INSERT INTO messages (conversation_id, role, content)
         VALUES ($1, $2, $3)
         RETURNING id, role, content, created_at`,
        [conversationId, role, content]
      );
      await setupPool.query(
        `UPDATE conversations
         SET updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [conversationId]
      );
    }
  } finally {
    // Closing this pool simulates the original application DB connection ending.
    await setupPool.end();
  }

  const reloadPool = new Pool({ connectionString });
  try {
    const reloaded = await reloadPool.query(
      `SELECT c.session_id, c.user_id, m.role, m.content
       FROM conversations c
       JOIN messages m ON m.conversation_id = c.id
       WHERE c.session_id = $1 AND c.user_id = $2
       ORDER BY m.id ASC`,
      [sessionId, userId]
    );

    assert.equal(reloaded.rows.length, 2, "both turns must still exist after reconnect");
    assert.deepEqual(
      reloaded.rows.map(row => ({ role: row.role, content: row.content })),
      [
        { role: "user", content: userContent },
        { role: "assistant", content: assistantContent }
      ],
      "conversation history must reload in the original order with exact content"
    );
    assert.equal(reloaded.rows[0].session_id, sessionId);
    assert.equal(Number(reloaded.rows[0].user_id), userId);
  } finally {
    if (conversationId !== undefined) {
      await reloadPool.query("DELETE FROM messages WHERE conversation_id = $1", [conversationId]);
      await reloadPool.query("DELETE FROM conversations WHERE id = $1", [conversationId]);
    }
    await reloadPool.end();
  }
});
