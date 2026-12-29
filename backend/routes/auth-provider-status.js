"use strict";

const express = require("express");

function isConfigured(env, names) {
  return names.every((name) => Boolean(String(env[name] || "").trim()));
}

function getAuthProviderStatus(env = process.env) {
  const emailCode = isConfigured(env, ["RESEND_API_KEY"]) &&
    Boolean(String(env.RESEND_FROM_EMAIL || env.AUTH_EMAIL_FROM || "").trim()) &&
    String(env.RESEND_FREE_TIER_CONFIRMED || "").toLowerCase() === "true";

  return {
    providers: [
      { id: "email_password", label: "Email and password", enabled: true, mode: "password" },
      { id: "email_code", label: "Email verification code", enabled: emailCode, mode: "otp" },
      { id: "google", label: "Google", enabled: isConfigured(env, ["GOOGLE_SIGNIN_CLIENT_ID", "GOOGLE_SIGNIN_CLIENT_SECRET", "GOOGLE_SIGNIN_REDIRECT_URI"]), mode: "oauth" },
      { id: "facebook", label: "Facebook", enabled: isConfigured(env, ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET", "FACEBOOK_SIGNIN_REDIRECT_URI"]), mode: "oauth" },
      { id: "telegram", label: "Telegram", enabled: isConfigured(env, ["TELEGRAM_LOGIN_CLIENT_ID", "TELEGRAM_LOGIN_CLIENT_SECRET", "TELEGRAM_LOGIN_REDIRECT_URI"]), mode: "oidc" },
      { id: "apple", label: "Apple", enabled: isConfigured(env, ["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY", "APPLE_SIGNIN_REDIRECT_URI"]), mode: "oidc" },
      { id: "microsoft", label: "Microsoft", enabled: isConfigured(env, ["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET", "MICROSOFT_TENANT_ID", "MICROSOFT_SIGNIN_REDIRECT_URI"]), mode: "oidc" },
      { id: "phone", label: "Phone verification code", enabled: isConfigured(env, ["SMS_PROVIDER", "SMS_API_KEY", "SMS_FROM_NUMBER"]), mode: "otp" }
    ]
  };
}

function createAuthProviderStatusRouter({ env = process.env } = {}) {
  const router = express.Router();
  router.get("/providers", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    return res.json({ success: true, ...getAuthProviderStatus(env) });
  });
  return router;
}

module.exports = { createAuthProviderStatusRouter, getAuthProviderStatus };
