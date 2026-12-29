"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { getAuthProviderStatus } = require("./auth-provider-status");
const { getResendSender, getSenderDomain, isVerifiedResendSender } = require("../core/resend-sender-policy");

test("provider status enables only methods with complete credentials", () => {
  const result = getAuthProviderStatus({
    RESEND_API_KEY: "configured",
    AUTH_EMAIL_FROM: "auth@example.test",
    RESEND_FREE_TIER_CONFIRMED: "true",
    RESEND_SENDER_DOMAIN_VERIFIED: "true",
    GOOGLE_SIGNIN_CLIENT_ID: "id",
    GOOGLE_SIGNIN_CLIENT_SECRET: "secret",
    GOOGLE_SIGNIN_REDIRECT_URI: "https://api.example.test/api/auth/google/callback",
    GOOGLE_OAUTH_STATE_SECRET: "state-secret-that-is-at-least-32-characters",
    IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY: "A".repeat(43),
    GOOGLE_SIGNIN_FRONTEND_ORIGIN: "https://app.example.test",
    FACEBOOK_APP_ID: "partial"
  });
  const byId = Object.fromEntries(result.providers.map((provider) => [provider.id, provider]));
  assert.equal(byId.email_password.enabled, true);
  assert.equal(byId.email_code.enabled, true);
  assert.equal(byId.google.configured, true);
  assert.equal(byId.google.implemented, true);
  assert.equal(byId.google.enabled, true);
  assert.equal(byId.facebook.configured, false);
  assert.equal(byId.facebook.enabled, false);
  assert.equal(byId.telegram.enabled, false);
  assert.equal(byId.phone.enabled, false);
});

test("email code sign-in stays disabled until sender domain and free-tier confirmation exist", () => {
  const result = getAuthProviderStatus({
    RESEND_API_KEY: "configured",
    AUTH_EMAIL_FROM: "auth@example.test"
  });
  const emailCode = result.providers.find((provider) => provider.id === "email_code");
  assert.equal(emailCode.enabled, false);
});

test("Resend test sender cannot enable platform-wide email-code sign-in", () => {
  const result = getAuthProviderStatus({
    RESEND_API_KEY: "configured",
    AUTH_EMAIL_FROM: "Nkwasibwe Test <onboarding@resend.dev>",
    RESEND_FREE_TIER_CONFIRMED: "true",
    RESEND_SENDER_DOMAIN_VERIFIED: "true"
  });
  const emailCode = result.providers.find((provider) => provider.id === "email_code");
  assert.equal(emailCode.configured, false);
  assert.equal(emailCode.enabled, false);
});

test("Resend shared test subdomains cannot enable platform-wide email-code sign-in", () => {
  const result = getAuthProviderStatus({
    RESEND_API_KEY: "configured",
    AUTH_EMAIL_FROM: "Auth <no-reply@mail.resend.dev>",
    RESEND_FREE_TIER_CONFIRMED: "true",
    RESEND_SENDER_DOMAIN_VERIFIED: "true"
  });
  const emailCode = result.providers.find((provider) => provider.id === "email_code");
  assert.equal(emailCode.enabled, false);
});

test("email-code sign-in requires explicit verified-domain confirmation", () => {
  const result = getAuthProviderStatus({
    RESEND_API_KEY: "configured",
    AUTH_EMAIL_FROM: "Nkwasibwe Auth <no-reply@example.test>",
    RESEND_FREE_TIER_CONFIRMED: "true"
  });
  const emailCode = result.providers.find((provider) => provider.id === "email_code");
  assert.equal(emailCode.configured, false);
  assert.equal(emailCode.enabled, false);
});

test("provider status contains no credential values", () => {
  const result = JSON.stringify(getAuthProviderStatus({
    GOOGLE_SIGNIN_CLIENT_ID: "do-not-return-this",
    GOOGLE_SIGNIN_CLIENT_SECRET: "do-not-return-this-either"
  }));
  assert.equal(result.includes("do-not-return-this"), false);
});

test("frontend hides email-code sign-in unless backend confirms it is enabled and implemented", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const frontend = fs.readFileSync(path.join(__dirname, "../../app.js"), "utf8");
  assert.match(frontend, /emailOtpAvailable = Boolean\(emailCode\?\.enabled && emailCode\?\.implemented\)/);
  assert.match(frontend, /emailOtpAvailable = false;[\s\S]{0,100}otpButton\.style\.display = "none"/);
});


test("verified Resend sender policy rejects unverified and shared test domains", () => {
  assert.equal(isVerifiedResendSender({ RESEND_SENDER_DOMAIN_VERIFIED: "true", AUTH_EMAIL_FROM: "auth@example.test" }), true);
  assert.equal(isVerifiedResendSender({ RESEND_SENDER_DOMAIN_VERIFIED: "false", AUTH_EMAIL_FROM: "auth@example.test" }), false);
  assert.equal(isVerifiedResendSender({ RESEND_SENDER_DOMAIN_VERIFIED: "true", AUTH_EMAIL_FROM: "onboarding@resend.dev" }), false);
  assert.equal(isVerifiedResendSender({ RESEND_SENDER_DOMAIN_VERIFIED: "true", AUTH_EMAIL_FROM: "Auth <no-reply@mail.resend.dev>" }), false);
});

test("verified Resend sender policy rejects malformed sender values and supports the configured sender fallback", () => {
  assert.equal(getSenderDomain("Name <no-reply@example.test>"), "example.test");
  assert.equal(getSenderDomain("no-reply@example.test\\r\\nBcc:attacker@example.test"), "");
  assert.equal(getSenderDomain("no-reply@bad..example.test"), "");
  assert.equal(getResendSender({ AUTH_EMAIL_FROM: "auth@example.test" }), "auth@example.test");
  assert.equal(isVerifiedResendSender({ RESEND_SENDER_DOMAIN_VERIFIED: "true", RESEND_FROM_EMAIL: "auth@example.test" }), true);
});
