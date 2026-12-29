"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createOAuthIdentityRepository } = require("./oauth-identity-repository");

function fixture() {
  const identities = new Map();
  const calls = [];
  let released = 0;
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/SELECT user_id FROM oauth_provider_identities/.test(sql)) {
        const row = identities.get(params.join(":"));
        return { rows: row ? [{ user_id: row.userId }] : [] };
      }
      if (/UPDATE oauth_provider_identities/.test(sql)) {
        const key = [params[1], params[2]].join(":");
        const row = identities.get(key);
        if (!row || row.userId !== params[0] || row.revoked) return { rows: [] };
        row.revoked = true;
        return { rows: [{ user_id: row.userId }] };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, params = []) {
          calls.push({ sql, params });
          if (/SELECT user_id FROM oauth_provider_identities/.test(sql)) {
            const row = identities.get(params.join(":"));
            return { rows: row && !row.revoked ? [{ user_id: row.userId }] : [] };
          }
          if (/INSERT INTO oauth_provider_identities/.test(sql)) {
            const key = [params[1], params[2]].join(":");
            if (identities.has(key) && !identities.get(key).revoked) throw new Error("duplicate");
            identities.set(key, { userId: params[0], revoked: false });
            return { rows: [] };
          }
          if (/UPDATE oauth_provider_identities/.test(sql)) {
            const key = [params[1], params[2]].join(":");
            const row = identities.get(key);
            if (!row || row.userId !== params[0] || row.revoked) return { rows: [] };
            row.revoked = true;
            return { rows: [{ user_id: row.userId }] };
          }
          return { rows: [] };
        },
        release() { released += 1; }
      };
    }
  };
  const repository = createOAuthIdentityRepository({ pool, now: () => 1_800_000_000_000 });
  return { repository, identities, calls, get released() { return released; } };
}

test("unknown provider subject never silently creates or links an account", async () => {
  const { repository, identities } = fixture();
  assert.deepEqual(await repository.resolveSignIn("google", "sub-1"), { status: "account_link_required" });
  assert.equal(identities.size, 0);
});

test("links only after recent re-authentication and resolves by immutable subject", async () => {
  const { repository, identities, calls } = fixture();
  await assert.rejects(repository.linkIdentity({ provider: "google", subject: "sub-1", userId: 7, reauthenticatedAt: 1 }), { code: "OAUTH_REAUTH_REQUIRED" });
  const result = await repository.linkIdentity({ provider: "google", subject: "sub-1", userId: 7, reauthenticatedAt: 1_800_000_000_000 });
  assert.deepEqual(result, { status: "linked", userId: 7 });
  assert.deepEqual(await repository.resolveSignIn("google", "sub-1"), { status: "linked", userId: 7 });
  assert.ok(calls.some(call => /pg_advisory_xact_lock/.test(call.sql)));
  assert.ok(calls.some(call => /oauth_identity_linked/.test(call.sql)));
  assert.equal(identities.size, 1);
});

test("does not allow one provider subject to link to a second user", async () => {
  const { repository } = fixture();
  await repository.linkIdentity({ provider: "apple", subject: "subject", userId: 1, reauthenticatedAt: 1_800_000_000_000 });
  await assert.rejects(repository.linkIdentity({ provider: "apple", subject: "subject", userId: 2, reauthenticatedAt: 1_800_000_000_000 }), { code: "OAUTH_IDENTITY_ALREADY_LINKED" });
});

test("requires re-authentication for unlink and permits only the owning user", async () => {
  const { repository } = fixture();
  await repository.linkIdentity({ provider: "microsoft", subject: "s", userId: 3, reauthenticatedAt: 1_800_000_000_000 });
  assert.deepEqual(await repository.revokeIdentity({ provider: "microsoft", subject: "s", userId: 4, reauthenticatedAt: 1_800_000_000_000 }), { status: "not_linked" });
  assert.deepEqual(await repository.revokeIdentity({ provider: "microsoft", subject: "s", userId: 3, reauthenticatedAt: 1_800_000_000_000 }), { status: "unlinked", userId: 3 });
});

test("rejects malformed identity inputs", async () => {
  const { repository } = fixture();
  await assert.rejects(repository.resolveSignIn("other", "sub"), { code: "OAUTH_PROVIDER_UNSUPPORTED" });
  await assert.rejects(repository.resolveSignIn("google", "bad\u0000subject"), { code: "OAUTH_SUBJECT_INVALID" });
});
