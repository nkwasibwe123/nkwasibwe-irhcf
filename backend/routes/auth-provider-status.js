"use strict";

const express = require("express");

const PROVIDERS = Object.freeze([
  { id: "google", label: "Google", env: ["GOOGLE_LOGIN_CLIENT_ID", "GOOGLE_LOGIN_CLIENT_SECRET", "GOOGLE_LOGIN_REDIRECT_URI"], protocol: "openid-connect" },
  { id: "facebook", label: "Facebook", env: ["FACEBOOK_LOGIN_APP_ID", "FACEBOOK_LOGIN_APP_SECRET", "FACEBOOK_LOGIN_REDIRECT_URI"], protocol: "oauth2" },
  { id: "telegram", label: "Telegram", env: ["TELEGRAM_LOGIN_CLIENT_ID", "TELEGRAM_LOGIN_CLIENT_SECRET", "TELEGRAM_LOGIN_REDIRECT_URI"], protocol: "openid-connect" },
  { id: "apple", label: "Apple", env: ["APPLE_LOGIN_CLIENT_ID", "APPLE_LOGIN_TEAM_ID", "APPLE_LOGIN_KEY_ID", "APPLE_LOGIN_PRIVATE_KEY", "APPLE_LOGIN_REDIRECT_URI"], protocol: "openid-connect" },
  { id: "microsoft", label: "Microsoft", env: ["MICROSOFT_LOGIN_CLIENT_ID", "MICROSOFT_LOGIN_CLIENT_SECRET", "MICROSOFT_LOGIN_REDIRECT_URI"], protocol: "openid-connect" }
]);

function isConfigured(env, names) {
  return names.every((name) => typeof env[name] === "string" && env[name].trim().length > 0);
}

function getAuthenticationProviderStatus(env = process.env) {
  return {
    providers: PROVIDERS.map(({ id, label, env: required, protocol }) => ({
      id,
      label,
      protocol,
      configured: isConfigured(env, required)
    })),
    emailCode: {
      configured: ["IRHCF_SMTP_HOST", "IRHCF_SMTP_USER", "IRHCF_SMTP_PASSWORD", "IRHCF_EMAIL_FROM"]
        .every((name) => typeof env[name] === "string" && env[name].trim().length > 0)
    },
    policy: {
      providerEmailMustBeVerified: true,
      ownerAccessGrantedByProviderLogin: false,
      otpRequiredAfterProviderLogin: true
    }
  };
}

function createAuthenticationProviderRouter({ env = process.env } = {}) {
  const router = express.Router();
  router.get("/providers", (_req, res) => {
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, ...getAuthenticationProviderStatus(env) });
  });
  return router;
}

module.exports = { PROVIDERS, getAuthenticationProviderStatus, createAuthenticationProviderRouter };
