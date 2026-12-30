"use strict";

const express = require("express");
const crypto = require("node:crypto");
const { createAuthorizationRequest, exchangeAuthorizationCode, verifyIdToken } = require("../integrations/google-oidc");
const { createOAuthContextCipher, decodeKey } = require("../core/oauth-context-cipher");
const { createOAuthTransactionStore } = require("../core/oauth-transaction-store");

function configured(env) {
  const required = [
    "GOOGLE_SIGNIN_CLIENT_ID",
    "GOOGLE_SIGNIN_CLIENT_SECRET",
    "GOOGLE_SIGNIN_REDIRECT_URI",
    "GOOGLE_OAUTH_STATE_SECRET",
    "IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY",
    "GOOGLE_SIGNIN_FRONTEND_ORIGIN"
  ];
  if (!required.every((key) => Boolean(String(env[key] || "").trim()))) return false;
  try {
    if (String(env.GOOGLE_OAUTH_STATE_SECRET).length < 32) return false;
    decodeKey(env.IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY);
    const redirect = new URL(env.GOOGLE_SIGNIN_REDIRECT_URI);
    if (redirect.protocol !== "https:") return false;
    const origin = new URL(env.GOOGLE_SIGNIN_FRONTEND_ORIGIN);
    return origin.protocol === "https:" && origin.pathname === "/" && !origin.search && !origin.hash;
  } catch {
    return false;
  }
}

function safeJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

function createGoogleSignInRouter({ pool, bcrypt, issueToken, safeUser, checkRateLimit, authenticateToken, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!pool?.query || !pool?.connect || !bcrypt?.hash || typeof issueToken !== "function" || typeof safeUser !== "function" || typeof checkRateLimit !== "function" || typeof authenticateToken !== "function") {
    throw new TypeError("Google sign-in requires database, password hashing, and token services.");
  }

  const router = express.Router();

  function getServices() {
    if (!configured(env)) {
      throw Object.assign(new Error("Google sign-in is not configured."), { code: "GOOGLE_SIGNIN_NOT_CONFIGURED" });
    }
    const cipher = createOAuthContextCipher({ key: env.IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY });
    const transactions = createOAuthTransactionStore({
      pool,
      encryptPayload: cipher.encryptPayload,
      decryptPayload: cipher.decryptPayload
    });
    return { transactions, frontendOrigin: new URL(env.GOOGLE_SIGNIN_FRONTEND_ORIGIN).origin };
  }

  router.get("/google/start", async (req, res) => {
    const rate = checkRateLimit(req, "google-signin-start", 10);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "GOOGLE_SIGNIN_RATE_LIMITED" });
    }
    try {
      const { transactions } = getServices();
      const request = createAuthorizationRequest({ env });
      await transactions.create({
        provider: "google",
        intent: "sign_in",
        state: request.state,
        nonce: request.nonce,
        codeVerifier: request.codeVerifier,
        redirectUri: env.GOOGLE_SIGNIN_REDIRECT_URI
      });
      return res.redirect(302, request.url);
    } catch (error) {
      return res.status(error.code === "GOOGLE_SIGNIN_NOT_CONFIGURED" ? 503 : 500).json({
        success: false,
        code: error.code || "GOOGLE_SIGNIN_START_FAILED",
        error: error.code === "GOOGLE_SIGNIN_NOT_CONFIGURED" ? "Google sign-in is not configured." : "Could not start Google sign-in."
      });
    }
  });

  // Account linking requires an authenticated IRHCF session.
  router.post("/google/link/start", authenticateToken, async (req, res) => {
    const rate = checkRateLimit(req, "google-account-link-start", 5);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "GOOGLE_LINK_RATE_LIMITED" });
    }
    try {
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!password || password.length > 1024) {
        return res.status(401).json({ success: false, code: "GOOGLE_LINK_REAUTH_REQUIRED", error: "Re-enter your IRHCF password to confirm account ownership." });
      }
      const account = await pool.query("SELECT password_hash FROM users WHERE id = $1 LIMIT 1", [Number(req.user.id)]);
      const passwordHash = account.rows?.[0]?.password_hash;
      if (!passwordHash || typeof bcrypt.compare !== "function" || !(await bcrypt.compare(password, passwordHash))) {
        return res.status(401).json({ success: false, code: "GOOGLE_LINK_REAUTH_FAILED", error: "The password could not be verified. No account changes were made." });
      }
      const { transactions } = getServices();
      const request = createAuthorizationRequest({ env });
      await transactions.create({
        provider: "google", intent: "link_account", userId: Number(req.user.id),
        state: request.state, nonce: request.nonce, codeVerifier: request.codeVerifier,
        redirectUri: env.GOOGLE_SIGNIN_REDIRECT_URI
      });
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, authorizationUrl: request.url });
    } catch (error) {
      return res.status(error.code === "GOOGLE_SIGNIN_NOT_CONFIGURED" ? 503 : 500).json({
        success: false,
        code: error.code || "GOOGLE_LINK_START_FAILED",
        error: error.code === "GOOGLE_SIGNIN_NOT_CONFIGURED" ? "Google sign-in is not configured." : "Could not start secure Google account linking."
      });
    }
  });

  router.get("/google/link/status", authenticateToken, async (req, res) => {
    const rate = checkRateLimit(req, "google-account-link-status", 20);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).json({ success: false, code: "GOOGLE_LINK_STATUS_RATE_LIMITED" });
    }
    try {
      const result = await pool.query(
        "SELECT created_at FROM oauth_provider_identities WHERE provider = 'google' AND user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1",
        [Number(req.user.id)]
      );
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, linked: Boolean(result.rows?.length), linkedAt: result.rows?.[0]?.created_at || null });
    } catch {
      return res.status(503).json({ success: false, code: "GOOGLE_LINK_STATUS_UNAVAILABLE" });
    }
  });

  router.get("/google/callback", async (req, res) => {
    const rate = checkRateLimit(req, "google-signin-callback", 20);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfter || 60));
      return res.status(429).type("text").send("Too many sign-in attempts. Please try again later.");
    }
    let frontendOrigin = "";
    let oauthIntent = "sign_in";
    let failureStage = "configuration";
    try {
      const services = getServices();
      frontendOrigin = services.frontendOrigin;
      failureStage = "google_authorization_response";
      if (req.query.error) throw Object.assign(new Error("Google sign-in was cancelled or denied."), { code: "GOOGLE_SIGNIN_CANCELLED" });
      failureStage = "oauth_transaction_consume";
      let transaction;
      try {
        transaction = await services.transactions.consume({
          provider: "google", intent: "link_account", state: String(req.query.state || "")
        });
      } catch (error) {
        if (error.code !== "OAUTH_TRANSACTION_UNAVAILABLE") throw error;
        transaction = await services.transactions.consume({
          provider: "google", intent: "sign_in", state: String(req.query.state || "")
        });
      }
      oauthIntent = transaction.intent;
      failureStage = "authorization_code_exchange";
      const tokens = await exchangeAuthorizationCode({
        code: String(req.query.code || ""),
        codeVerifier: transaction.codeVerifier,
        env,
        fetchImpl
      });
      failureStage = "id_token_verification";
      const identity = await verifyIdToken(tokens.id_token, {
        clientId: env.GOOGLE_SIGNIN_CLIENT_ID,
        nonce: transaction.nonce,
        fetchImpl
      });

      let user = null;
      if (transaction.intent === "link_account") {
        failureStage = "account_link";
        if (identity.emailVerified !== true) {
          throw Object.assign(new Error("Google email must be verified before linking."), { code: "OAUTH_GOOGLE_EMAIL_UNVERIFIED" });
        }
        const client = await pool.connect();
        let inTransaction = false;
        try {
          await client.query("BEGIN");
          inTransaction = true;
          const accountResult = await client.query(
            "SELECT id,name,email,created_at,updated_at,token_version FROM users WHERE id = $1 FOR UPDATE",
            [transaction.userId]
          );
          user = accountResult.rows?.[0] || null;
          if (!user) throw Object.assign(new Error("The signed-in IRHCF account could not be found."), { code: "OAUTH_LINK_ACCOUNT_NOT_FOUND" });
          if (String(user.email || "").trim().toLowerCase() !== String(identity.email || "").trim().toLowerCase()) {
            throw Object.assign(new Error("Use a Google account with the same verified email address as your IRHCF account. No accounts were merged."), { code: "OAUTH_LINK_EMAIL_MISMATCH" });
          }
          const existing = await client.query(
            "SELECT user_id FROM oauth_provider_identities WHERE provider = 'google' AND provider_subject = $1 AND revoked_at IS NULL LIMIT 1",
            [identity.subject]
          );
          if (existing.rows?.length && Number(existing.rows[0].user_id) !== Number(user.id)) {
            throw Object.assign(new Error("This Google account is already linked to another IRHCF account."), { code: "OAUTH_IDENTITY_ALREADY_LINKED" });
          }
          if (!existing.rows?.length) {
            await client.query(
              "INSERT INTO oauth_provider_identities (user_id,provider,provider_subject) VALUES ($1,'google',$2)",
              [user.id, identity.subject]
            );
            await client.query(
              "INSERT INTO audit_events (user_id,action,platform,resource,status,risk,metadata) VALUES ($1,'oauth_identity_linked','google','oauth_provider_identity','success','low',$2::jsonb)",
              [user.id, JSON.stringify({ provider: "google", email_verified: true, linking_method: "authenticated_same_email" })]
            );
          } else {
            await client.query(
              "INSERT INTO audit_events (user_id,action,platform,resource,status,risk,metadata) VALUES ($1,'oauth_identity_link_confirmed','google','oauth_provider_identity','success','low',$2::jsonb)",
              [user.id, JSON.stringify({ provider: "google", email_verified: true, already_linked: true })]
            );
          }
          await client.query("COMMIT");
          inTransaction = false;
        } catch (error) {
          if (inTransaction) { try { await client.query("ROLLBACK"); } catch {} }
          if (error.code === "23505") {
            throw Object.assign(new Error("This Google account is already linked to an IRHCF account. No account changes were made."), { code: "OAUTH_IDENTITY_ALREADY_LINKED" });
          }
          throw error;
        } finally {
          client.release();
        }
      } else {
      failureStage = "account_lookup";
      let userResult = await pool.query(
        "SELECT id,name,email,created_at,updated_at,token_version FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
        [identity.email]
      );
      user = userResult.rows?.[0] || null;

      if (user) {
        failureStage = "account_link_check";
        const linked = await pool.query(
          "SELECT user_id FROM oauth_provider_identities WHERE provider = 'google' AND provider_subject = $1 AND revoked_at IS NULL LIMIT 1",
          [identity.subject]
        );
        if (!linked.rows?.length || Number(linked.rows[0].user_id) !== Number(user.id)) {
          throw Object.assign(new Error("This email already belongs to an IRHCF account. Sign in with your existing method, then open Settings → Account & session to link the matching Google account."), { code: "OAUTH_ACCOUNT_LINK_REQUIRED" });
        }
      } else {
        failureStage = "account_create";
        const randomPassword = crypto.randomBytes(48).toString("base64url");
        const passwordHash = await bcrypt.hash(randomPassword, 12);
        const client = await pool.connect();
        let inTransaction = false;
        try {
          await client.query("BEGIN");
          inTransaction = true;
          const inserted = await client.query(
            "INSERT INTO users (name,email,password_hash) VALUES ($1,$2,$3) RETURNING id,name,email,created_at,updated_at,token_version",
            [identity.name || identity.email.split("@")[0], identity.email, passwordHash]
          );
          user = inserted.rows?.[0];
          if (!user) throw new Error("Google account creation failed.");
          await client.query(
            "INSERT INTO oauth_provider_identities (user_id,provider,provider_subject) VALUES ($1,'google',$2)",
            [user.id, identity.subject]
          );
          await client.query(
            "INSERT INTO audit_events (user_id,action,platform,resource,status,risk,metadata) VALUES ($1,'oauth_identity_created','google','oauth_provider_identity','success','low',$2::jsonb)",
            [user.id, JSON.stringify({ provider: "google", email_verified: true })]
          );
          await client.query("COMMIT");
          inTransaction = false;
        } catch (error) {
          if (inTransaction) {
            try { await client.query("ROLLBACK"); } catch {}
          }
          if (error.code === "23505") {
            throw Object.assign(new Error("An IRHCF account already exists for this email. Sign in with your existing method, then link Google from Settings → Account & session."), { code: "OAUTH_ACCOUNT_LINK_REQUIRED" });
          }
          throw error;
        } finally {
          client.release();
        }
      }
      }

      failureStage = "session_issue";
      const token = transaction.intent === "sign_in" ? issueToken(user) : undefined;
      const payload = { type: transaction.intent === "link_account" ? "IRHCF_GOOGLE_LINK" : "IRHCF_GOOGLE_SIGNIN", success: true, token, user: transaction.intent === "sign_in" ? safeUser(user) : undefined };
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
      const successText = transaction.intent === "link_account" ? "Google account linked successfully. You may close this window." : "Google sign-in complete. You may close this window.";
      return res.status(200).type("html").send(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>Google authentication</title></head><body><p>" + successText + "</p><script>if(window.opener){window.opener.postMessage(" +
        safeJson(payload) + "," + safeJson(frontendOrigin) +
        ");}window.close();</script></body></html>"
      );
    } catch (error) {
      const safeCode = /^[A-Z0-9_]{1,80}$/.test(String(error?.code || "")) ? String(error.code) : "UNCLASSIFIED_ERROR";
      const safeStatus = Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599 ? error.status : null;
      console.error("[GOOGLE_SIGNIN_FAILURE]", JSON.stringify({
        stage: failureStage,
        code: safeCode,
        status: safeStatus,
        providerError: /^[A-Za-z0-9_.-]{1,100}$/.test(String(error?.providerError || "")) ? String(error.providerError) : null,
        providerErrorDescription: typeof error?.providerErrorDescription === "string"
          ? error.providerErrorDescription.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200) : null,
        errorName: /^[A-Za-z0-9_]{1,60}$/.test(String(error?.name || "")) ? String(error.name) : "Error"
      }));
      const known = new Set(["GOOGLE_SIGNIN_NOT_CONFIGURED", "GOOGLE_SIGNIN_CANCELLED", "OAUTH_ACCOUNT_LINK_REQUIRED", "OAUTH_TRANSACTION_UNAVAILABLE", "GOOGLE_OIDC_CLAIMS_INVALID", "OAUTH_LINK_ACCOUNT_NOT_FOUND", "OAUTH_LINK_EMAIL_MISMATCH", "OAUTH_GOOGLE_EMAIL_UNVERIFIED", "OAUTH_IDENTITY_ALREADY_LINKED"]);
      const message = known.has(error.code)
        ? (error.code === "OAUTH_ACCOUNT_LINK_REQUIRED" || error.code.startsWith("OAUTH_LINK_") || error.code === "OAUTH_IDENTITY_ALREADY_LINKED" || error.code === "OAUTH_GOOGLE_EMAIL_UNVERIFIED" ? error.message : "Google sign-in could not be completed. Please try again.")
        : "Google sign-in could not be completed. Please try again.";
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
      return res.status(200).type("html").send(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>Google sign-in</title></head><body><p>" +
        message.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]) +
        "</p><script>if(window.opener){window.opener.postMessage(" +
        safeJson({ type: oauthIntent === "link_account" ? "IRHCF_GOOGLE_LINK" : "IRHCF_GOOGLE_SIGNIN", success: false, error: message, errorCode: safeCode }) + "," +
        safeJson(frontendOrigin || String(env.GOOGLE_SIGNIN_FRONTEND_ORIGIN || "")) +
        ");}window.close();</script></body></html>"
      );
    }
  });

  return router;
}

module.exports = { createGoogleSignInRouter, configured };
