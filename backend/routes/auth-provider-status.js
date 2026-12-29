"use strict";

const express = require("express");

function isConfigured(env, names) {
  return names.every((name) => Boolean(String(env[name] || "").trim()));
}

function getSenderDomain(value) {
  const sender = String(value || "").trim();
  const address = sender.match(/<([^<>]+)>/)?.[1] || sender;
  const match = address.match(/^[^@\s]+@([^@\s]+)$/);
  return match ? match[1].toLowerCase() : "";
}

function getAuthProviderStatus(env = process.env) {
  const sender = env.RESEND_FROM_EMAIL || env.AUTH_EMAIL_FROM || "";
  const senderDomain = getSenderDomain(sender);
  const verifiedSenderDomain = String(env.RESEND_SENDER_DOMAIN_VERIFIED || "").toLowerCase() === "true" &&
    Boolean(senderDomain) && senderDomain !== "resend.dev" && !senderDomain.endsWith(".resend.dev");
  const emailCodeConfigured = isConfigured(env, ["RESEND_API_KEY"]) &&
    Boolean(senderDomain) &&
    verifiedSenderDomain &&
    String(env.RESEND_FREE_TIER_CONFIRMED || "").toLowerCase() === "true";

  const providers = [
    { id: "email_password", label: "Email and password", configured: true, implemented: true, enabled: true, mode: "password" },
    { id: "email_code", label: "Email verification code", configured: emailCodeConfigured, implemented: true, enabled: emailCodeConfigured, mode: "otp" },
    { id: "google", label: "Google", configured: isConfigured(env, ["GOOGLE_SIGNIN_CLIENT_ID", "GOOGLE_SIGNIN_CLIENT_SECRET", "GOOGLE_SIGNIN_REDIRECT_URI"]), implemented: false, enabled: false, mode: "oauth" },
    { id: "facebook", label: "Facebook", configured: isConfigured(env, ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET", "FACEBOOK_SIGNIN_REDIRECT_URI"]), implemented: false, enabled: false, mode: "oauth" },
    { id: "telegram", label: "Telegram", configured: isConfigured(env, ["TELEGRAM_LOGIN_CLIENT_ID", "TELEGRAM_LOGIN_CLIENT_SECRET", "TELEGRAM_LOGIN_REDIRECT_URI"]), implemented: false, enabled: false, mode: "oidc" },
    { id: "apple", label: "Apple", configured: isConfigured(env, ["APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY", "APPLE_SIGNIN_REDIRECT_URI"]), implemented: false, enabled: false, mode: "oidc" },
    { id: "microsoft", label: "Microsoft", configured: isConfigured(env, ["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET", "MICROSOFT_TENANT_ID", "MICROSOFT_SIGNIN_REDIRECT_URI"]), implemented: false, enabled: false, mode: "oidc" },
    { id: "phone", label: "Phone verification code", configured: isConfigured(env, ["SMS_PROVIDER", "SMS_API_KEY", "SMS_FROM_NUMBER"]), implemented: false, enabled: false, mode: "otp" }
  ];
  return { providers };
}

function createAuthProviderStatusRouter({ env = process.env } = {}) {
  const router = express.Router();
  router.get("/providers", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    return res.json({ success: true, ...getAuthProviderStatus(env) });
  });
  return router;
}

module.exports = { createAuthProviderStatusRouter, getAuthProviderStatus, getSenderDomain };
