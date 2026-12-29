"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { getAuthenticationProviderStatus } = require("./auth-provider-status");

test("identity providers remain unavailable until every required secret is configured", () => {
  const status = getAuthenticationProviderStatus({});
  assert.equal(status.providers.length, 5);
  assert.ok(status.providers.every((provider) => provider.configured === false));
  assert.equal(status.emailCode.configured, false);
});

test("provider readiness requires complete credentials and never enables owner access", () => {
  const env = {
    GOOGLE_LOGIN_CLIENT_ID: "id",
    GOOGLE_LOGIN_CLIENT_SECRET: "secret",
    GOOGLE_LOGIN_REDIRECT_URI: "https://app.example/auth/google/callback",
    IRHCF_SMTP_HOST: "smtp.example",
    IRHCF_SMTP_USER: "user",
    IRHCF_SMTP_PASSWORD: "password",
    IRHCF_EMAIL_FROM: "noreply@example.com"
  };
  const status = getAuthenticationProviderStatus(env);
  assert.equal(status.providers.find((item) => item.id === "google").configured, true);
  assert.equal(status.providers.find((item) => item.id === "facebook").configured, false);
  assert.equal(status.emailCode.configured, true);
  assert.equal(status.policy.providerEmailMustBeVerified, true);
  assert.equal(status.policy.ownerAccessGrantedByProviderLogin, false);
  assert.equal(status.policy.otpRequiredAfterProviderLogin, true);
});
