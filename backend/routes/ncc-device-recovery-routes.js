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

function createNccDeviceRecoveryRouter({
  recovery, recoveryCodeVault, googleProof, googleRecoveryFrontendOrigin,
  authenticateToken, checkRateLimit
} = {}) {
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

  function callbackPage(payload) {
    const message = JSON.stringify({ type: "IRHCF_NCC_GOOGLE_RECOVERY", ...payload })
      .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
    const target = JSON.stringify(recoveryFrontendOrigin);
    const html = "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"referrer\" content=\"no-referrer\"><title>NCC recovery verification</title></head><body><p>Google verification response received. Return to the NCC recovery window.</p><script>if(window.opener){window.opener.postMessage(" + message + "," + target + ");}window.close();</script></body></html>";
    return html;
  }

  if (recoveryCodeVault && typeof recoveryCodeVault.issue === "function") {
    // Plaintext recovery codes are returned once, never logged or persisted by this route.
    router.post("/codes/issue", authenticateToken, limit("ncc-recovery-codes-issue", 2), async (req, res) => {
      const id = userId(req);
      if (!id) return res.status(401).set("Cache-Control", "no-store").json({ success: false, code: "AUTH_REQUIRED" });
      if (req.body?.confirmReplace !== true) {
        return res.status(400).set("Cache-Control", "no-store").json({
          success: false, code: "NCC_RECOVERY_CODE_REPLACEMENT_CONFIRMATION_REQUIRED"
        });
      }
      try {
        const issued = await recoveryCodeVault.issue({ userId: id });
        if (!issued || !Array.isArray(issued.codes) || issued.codes.length < 1) {
          return res.status(503).set("Cache-Control", "no-store").json({
            success: false, code: "NCC_RECOVERY_CODE_ISSUANCE_UNAVAILABLE"
          });
        }
        return res.status(201).set("Cache-Control", "no-store").json({
          success: true,
          recoveryCodes: issued.codes,
          count: issued.codes.length,
          displayOnce: true,
          message: "Save these codes offline now. They will not be shown again. Issuing them revoked all previous unused recovery codes."
        });
      } catch {
        return res.status(503).set("Cache-Control", "no-store").json({
          success: false, code: "NCC_RECOVERY_CODE_ISSUANCE_UNAVAILABLE"
        });
      }
    });
  }

  router.post("/begin", authenticateToken, limit("ncc-device-recovery-begin", 3), async (req, res) => {
    const id = userId(req);
    if (!id) return res.status(401).set("Cache-Control", "no-store").json({ success: false, code: "AUTH_REQUIRED" });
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

  if (googleProof && typeof googleProof.begin === "function" && typeof googleProof.complete === "function") {
    // Google redirects without the IRHCF bearer token. This page relays only
    // the one-time code/state to a fixed origin. The authenticated /complete
    // route passes it to the coordinator for one-time verification.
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
        return res.status(200).type("html").send(callbackPage({ success: false, error: "GOOGLE_AUTHORIZATION_DENIED" }));
      }
      if (!code || code.length > 4096 || !state || state.length < 32 || state.length > 4096) {
        return res.status(400).type("html").send(callbackPage({ success: false, error: "GOOGLE_CALLBACK_INVALID" }));
      }
      return res.status(200).type("html").send(callbackPage({ success: true, code, state }));
    });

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
        if (error?.code === "NCC_OAUTH_REQUEST_INVALID") {
          return res.status(404).set("Cache-Control", "no-store").json({ success: false, code: error.code });
        }
        return res.status(503).set("Cache-Control", "no-store").json({ success: false, code: "NCC_GOOGLE_REAUTH_UNAVAILABLE" });
      }
    });
  }

  router.post("/complete", authenticateToken, limit("ncc-device-recovery-complete", 5), async (req, res) => {
    const id = userId(req);
    if (!id) return res.status(401).set("Cache-Control", "no-store").json({ success: false, code: "AUTH_REQUIRED" });
    const body = req.body || {};
    if (typeof body.requestId !== "string" || typeof body.challenge !== "string" ||
        typeof body.signature !== "string" || typeof body.recoveryCode !== "string" ||
        body.recoveryCode.length > 64 || body.challenge.length > 128 ||
        body.signature.length > 256 || body.requestId.length > 64 ||
        body.identityProof === undefined || body.identityProof === null) {
      return res.status(400).set("Cache-Control", "no-store").json({ success: false, code: "NCC_RECOVERY_INPUT_INVALID" });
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
