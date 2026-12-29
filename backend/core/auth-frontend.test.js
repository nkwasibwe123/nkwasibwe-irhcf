"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const server = fs.readFileSync(path.join(root, "backend/server.js"), "utf8");
const schema = fs.readFileSync(path.join(root, "backend/db/schema.js"), "utf8");

test("account UI exposes sign in, sign up and password recovery modes", () => {
  for (const marker of [
    'id="nkwasibweLoginTab"',
    "Sign in",
    "Sign up",
    'id="nkwasibweRegisterTab"',
    'id="nkwasibweForgotButton"',
    'id="nkwasibweAuthConfirm"',
    'id="nkwasibweAuthBack"',
    'setMode(resetToken ? "reset"',
    'API_ENDPOINTS.passwordForgot',
    'API_ENDPOINTS.passwordReset'
  ]) assert.ok(app.includes(marker), "Missing account UI marker: " + marker);
});

test("password recovery routes use a one-time token service and revoke sessions", () => {
  assert.match(server, /app\.post\("\/api\/password\/forgot"/);
  assert.match(server, /app\.post\("\/api\/password\/reset"/);
  assert.match(server, /createPasswordResetService\(/);
  assert.match(server, /RESEND_FREE_TIER_CONFIRMED/);
  assert.match(server, /tokenVersion/);
  assert.match(server, /AUTH_SESSION_REVOKED/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS password_reset_tokens/);
  assert.match(schema, /ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0/);
});

test("Software Factory workspace always queues build requests with a coding mandate", () => {
  assert.match(app, /build: \{ title: "Software Factory"/);
  assert.match(app, /senior software-engineering intelligence inside Nkwasibwe IRHCF/);
  assert.match(app, /category==="build"\|\|/);
  assert.match(app, /SOFTWARE FACTORY EXECUTION CONTRACT/);
  assert.match(app, /ZERO-COST AND RELEASE GATE/);
});


test("account password UI matches the backend minimum of eight characters", () => {
  assert.match(app, /minlength="8"/);
  assert.match(app, /passwordInput\.minLength = 8/);
  assert.match(app, /passwordInput\.autocomplete = \(registerMode \|\| resetMode\) \? "new-password" : "current-password"/);
  assert.match(app, /password\.length < 8/);
  assert.match(app, /Password igomba kuba nibura inyuguti 8/);
  assert.doesNotMatch(app, /minlength="6"|password\.length < 6|Password igomba kuba nibura inyuguti 6/);
});

test("new visitors are shown the account dialog and recovery links take priority", () => {
  assert.match(app, /const authenticated =\s*await restoreAuthentication\(\)/);
  assert.match(app, /if \(pendingPasswordResetToken\)/);
  assert.match(app, /showAuthenticationDialog\(\{ resetToken: pendingPasswordResetToken \}\)/);
  assert.match(app, /!authenticated/);
  assert.match(app, /showAuthenticationDialog\(\)/);
});

 

test("new account registration does not call the undefined systemLog helper after inserting a user", () => {
  const start = server.indexOf('app.post(\n  "/api/register"');
  const end = server.indexOf('// LOGIN', start);
  assert.ok(start >= 0, "Registration route must exist");
  const registrationRoute = server.slice(start, end > start ? end : start + 12000);
  assert.doesNotMatch(registrationRoute, /await systemLog\(/);
  assert.match(registrationRoute, /console\.info\("\[AUTH\] New user registered"/);
});

test("Google sign-in UI uses a popup and checks the backend message origin", () => {
  assert.ok(app.includes('id="nkwasibweGoogleSignInButton"'));
  assert.ok(app.includes('window.open(API_BASE_URL + "/api/auth/google/start"'));
  assert.ok(app.includes('event.origin !== new URL(API_BASE_URL).origin'));
  assert.ok(app.includes('event.data?.type !== "IRHCF_GOOGLE_SIGNIN"'));
  assert.ok(app.includes('googleProvider?.enabled && googleProvider?.implemented'));
  assert.ok(server.includes("createGoogleSignInRouter"));
});

test("Google sign-in validates OIDC and refuses implicit linking of an existing email", () => {
  const route = fs.readFileSync(path.join(root, "backend/routes/google-signin-auth.js"), "utf8");
  assert.ok(route.includes("verifyIdToken"));
  assert.ok(route.includes("transactions.consume"));
  assert.ok(route.includes("codeVerifier"));
  assert.ok(route.includes("oauth_provider_identities"));
  assert.ok(route.includes("OAUTH_ACCOUNT_LINK_REQUIRED"));
  assert.ok(route.includes("postMessage"));
  assert.ok(!route.includes("?token="));
});

 
test("Google sign-in configuration fails closed until all strong secrets and HTTPS origins exist", () => {
  const { configured } = require("../routes/google-signin-auth");
  assert.equal(configured({}), false);
  const env = {
    GOOGLE_SIGNIN_CLIENT_ID: "test-client",
    GOOGLE_SIGNIN_CLIENT_SECRET: "test-secret",
    GOOGLE_SIGNIN_REDIRECT_URI: "https://nkwasibwe-irhcf.onrender.com/api/auth/google/callback",
    GOOGLE_OAUTH_STATE_SECRET: "s".repeat(40),
    IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY: "A".repeat(43),
    GOOGLE_SIGNIN_FRONTEND_ORIGIN: "https://nkwasibwe-irhcf-web.onrender.com"
  };
  assert.equal(configured(env), true);
  assert.equal(configured({ ...env, GOOGLE_SIGNIN_FRONTEND_ORIGIN: "http://nkwasibwe-irhcf-web.onrender.com" }), false);
  assert.equal(configured({ ...env, IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY: "weak" }), false);
});


test("Google OIDC callback emits safe stage diagnostics without logging credentials or tokens", () => {
  const route = fs.readFileSync(path.join(root, "backend/routes/google-signin-auth.js"), "utf8");
  assert.match(route, /failureStage = "authorization_code_exchange"/);
  assert.match(route, /failureStage = "id_token_verification"/);
  assert.match(route, /failureStage = "account_lookup"/);
  assert.match(route, /\[GOOGLE_SIGNIN_FAILURE\]/);
  assert.match(route, /errorCode: safeCode/);
  assert.doesNotMatch(route, /console\.(?:log|error)\([^\n]*(?:client_secret|id_token|access_token|codeVerifier)/i);
});
