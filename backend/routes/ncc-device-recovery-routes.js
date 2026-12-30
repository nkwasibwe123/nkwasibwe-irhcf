"use strict";

const express = require("express");

const SAFE_ERRORS = new Map([
  ["NCC_DEVICE_NOT_RECOVERABLE", 409],
  ["NCC_REPLACEMENT_DEVICE_MUST_DIFFER", 400],
  ["NCC_RECOVERY_REQUEST_INVALID", 404],
  ["NCC_RECOVERY_COOLDOWN_ACTIVE", 409],
  ["NCC_RECOVERY_REQUEST_EXPIRED", 410],
  ["NCC_REPLACEMENT_DEVICE_PROOF_INVALID", 401],
  ["NCC_RECOVERY_CODE_INVALID", 401],
  ["NCC_IDENTITY_PROOF_INVALID", 401],
  ["NCC_DEVICE_BINDING_CONFLICT", 409]
]);

function createNccDeviceRecoveryRouter({ recovery, googleProof, googleRecoveryFrontendOrigin, authenticateToken, checkRateLimit } = {}) {
  if (!recovery || typeof recovery.begin !== "function" || typeof recovery.complete !== "function") {
    throw new TypeError("NCC device recovery service is required.");
  }
  if (typeof authenticateToken !== "function" || typeof checkRateLimit !== "function") {
    throw new TypeError("Authentication and rate limiting are required.");
  }
  let recoveryFrontendOrigin = "";
  if (googleProof) {
    try {
      const parsed = new URL(String(googleRecoveryFrontendOrigin || ""));
      if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
        throw new Error("HTTPS required");
      }
      if (parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password) {
        throw new Error("Origin only");
      }
      recoveryFrontendOrigin = parsed.origin;
    } catch {
      throw new TypeError("A valid HTTPS NCC recovery frontend origin is required when Google proof is enabled.");
    }
  }

  function safeJson(value) {
    return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
  }

  function callbackPage(payload, status = 200) {
    const message = safeJson({ type: "IRHCF_NCC_GOOGLE_RECOVERY", ...payload });
    const target = safeJson(recoveryFrontendOrigin);
    const html = "<!doctype html><html><head><meta charset=\\"utf-8\\"><meta name=\\"referrer\\" content=\\"no-referrer\\"><title>NCC recovery verification</title></head><body><p>Google verification response received. Return to the NCC recovery window.</p><script>if(window.opener){window.opener.postMessage(" + message + "," + target + ");}window.close();</script></body></html>";
    return { status, html };
  }

  const router = express.Router();

  function limit(key, max) {
    return (req, res, next) => {
      const result = checkRateLimit(req, key, max);
      if (result?.allowed === true) return next();
      res.set("Cache-Control", "no-store");
      res.set("Retry-After", String(Math.max(1, Number(result?.retryAfter) || 60)));
      return res.status(429).json({ success: false, code: "NCC_RATE_LIMITED" });
    };
  }

  function userId(req) {
    const id = Number(req.user?.id);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  router.post("/begin", authenticateToken, limit("ncc-device-recovery-begin", 3), async (req, res) => {
    const id = userId(req);
    if (!id) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
    try {
      const result = await recovery.begin({
        userId: id,
        replacementDeviceId: req.body?.replacementDeviceId,
        publicKeyJwk: req.body?.publicKey
      });
      return res.status(202).set("Cache-Control", "no-store").json({ success: true, recovery: result });
    } catch (error) {
      const status = SAFE_ERRORS.get(error?.code);
      if (status) return res.status(status).set("Cache-Control", "no-store").json({ success: false, code: error.code });
      return res.status(503).set("Cache-Control", "no-store").json({ success: false, code: "NCC_DEVICE_RECOVERY_UNAVAILABLE" });
    }
  });

  if (googleProof && typeof googleProof.begin === "function") {
    // Google redirects here without the IRHCF bearer token. This page only relays
    // the one-time OAuth response to the opener at a fixed, configured origin.
    // The authenticated /google/complete endpoint performs state, transaction,
    // PKCE, nonce, signature, account-link and recovery-request verification.
    router.get("/google/callback", limit("ncc-device-recovery-google-callback", 10), (req, res) => {
      const code = typeof req.query?.code === "string" ? req.query.code : "";
      const state = typeof req.query?.state === "string" ? req.query.state : "";
      const providerError = typeof req.query?.error === "string" ? req.query.error : "";
      res.set({
        "Cache-Control": "no-store, max-age=0",
        "Pragma": "no-cache",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
      });
      if (providerError) {
        const page = callbackPage({ success: false, error: "GOOGLE_AUTHORIZATION_DENIED" });
        return res.status(page.status).type("html").send(page.html);
      }
      if (!code || code.length > 4096 || !state || state.length < 32 || state.length > 4096) {
        const page = callbackPage({ success: false, error: "GOOGLE_CALLBACK_INVALID" }, 400);
        return res.status(page.status).type("html").send(page.html);
      }
      const page = callbackPage({ success: true, code, state });
      return res.status(page.status).type("html").send(page.html);
    });

    router.post("/google/complete", authenticateToken, limit("ncc-device-recovery-google-complete", 5), async (req, res) => {
      const id = userId(req);
      if (!id) return res.status(401).set("Cache-Control", "no-store").json({ success: false, code: "AUTH_REQUIRED" });
      const body = req.body || {};
      if (typeof body.requestId !== "string" || body.requestId.length > 64 ||
          typeof body.transactionId !== "string" || body.transactionId.length > 64 ||
          typeof body.state !== "string" || body.state.length < 32 || body.state.length > 4096 ||
          typeof body.code !== "string" || !body.code || body.code.length > 4096) {
        return res.status(400).set("Cache-Control", "no-store").json({ success: false, code: "NCC_GOOGLE_CALLBACK_INVALID" });
      }
      try {
        const result = await googleProof.complete({
          userId: id,
          transactionId: body.transactionId,
          state: body.state,
          code: body.code
        });
        if (result?.verified !== true || result.recoveryRequestId !== body.requestId) {
          return res.status(401).set("Cache-Control", "no-store").json({ success: false, code: "NCC_GOOGLE_IDENTITY_INVALID" });
        }
        return res.set("Cache-Control", "no-store").json({
          success: true,
          identityProof: {
            method: "google",
            transactionId: body.transactionId,
            state: body.state,
            code: body.code
          }
        });
      } catch (error) {
        const known = new Set(["NCC_OAUTH_CALLBACK_INVALID", "NCC_OAUTH_TRANSACTION_UNAVAILABLE", "NCC_OAUTH_CONTEXT_INVALID", "NCC_OAUTH_IDENTITY_INVALID", "NCC_OAUTH_IDENTITY_NOT_LINKED", "NCC_OAUTH_REQUEST_INVALID"]);
        const code = known.has(error?.code) ? error.code : "NCC_GOOGLE_REAUTH_UNAVAILABLE";
        const status = code === "NCC_OAUTH_IDENTITY_NOT_LINKED" || code === "NCC_OAUTH_IDENTITY_INVALID" ? 401 :
          code === "NCC_OAUTH_REQUEST_INVALID" ? 404 : code === "NCC_OAUTH_TRANSACTION_UNAVAILABLE" ? 409 : 503;
        return res.status(status).set("Cache-Control", "no-store").json({ success: false, code });
      }
    });
  }

    router.post("/google/begin", authenticateToken, limit("ncc-device-recovery-google-begin", 3), async (req, res) => {
      const id = userId(req);
      if (!id) return res.status(401).set("Cache-Control", "no-store").json({ success: false, code: "AUTH_REQUIRED" });
      const recoveryRequestId = req.body?.requestId;
      if (typeof recoveryRequestId !== "string" || recoveryRequestId.length > 64) {
        return res.status(400).set("Cache-Control", "no-store").json({ success: false, code: "NCC_RECOVERY_INPUT_INVALID" });
      }
      try {
        const result = await googleProof.begin({ userId: id, recoveryRequestId });
        return res.status(200).set("Cache-Control", "no-store").json({ success: true, google: result });
      } catch (error) {
        const status = SAFE_ERRORS.get(error?.code);
        if (status) return res.status(status).set("Cache-Control", "no-store").json({ success: false, code: error.code });
        if (error?.code === "NCC_OAUTH_REQUEST_INVALID") {
          return res.status(404).set("Cache-Control", "no-store").json({ success: false, code: error.code });
        }
        return res.status(503).set("Cache-Control", "no-store").json({ success: false, code: "NCC_GOOGLE_REAUTH_UNAVAILABLE" });
      }
    });
  }

  router.post("/complete", authenticateToken, limit("ncc-device-recovery-complete", 5), async (req, res) => {
    const id = userId(req);
    if (!id) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
    const body = req.body || {};
    if (typeof body.requestId !== "string" || typeof body.challenge !== "string" ||
        typeof body.signature !== "string" || typeof body.recoveryCode !== "string" ||
        body.recoveryCode.length > 64 || body.challenge.length > 128 ||
        body.signature.length > 256 || body.requestId.length > 64 ||
        body.identityProof === undefined || body.identityProof === null) {
      return res.status(400).json({ success: false, code: "NCC_RECOVERY_INPUT_INVALID" });
    }
    try {
      const result = await recovery.complete({
        userId: id,
        requestId: body.requestId,
        challenge: body.challenge,
        signature: body.signature,
        recoveryCode: body.recoveryCode,
        identityProof: body.identityProof
      });
      return res.set("Cache-Control", "no-store").json({ success: true, recovery: result });
    } catch (error) {
      const status = SAFE_ERRORS.get(error?.code);
      if (status) return res.status(status).set("Cache-Control", "no-store").json({ success: false, code: error.code });
      return res.status(503).set("Cache-Control", "no-store").json({ success: false, code: "NCC_DEVICE_RECOVERY_UNAVAILABLE" });
    }
  });

  return router;
}

module.exports = { createNccDeviceRecoveryRouter };
