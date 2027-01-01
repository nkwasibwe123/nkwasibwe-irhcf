"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const backendRoot = path.resolve(__dirname, "..");
const majorNode = Number(process.versions.node.split(".")[0]);

if (!Number.isInteger(majorNode) || majorNode < 20 || majorNode >= 23) {
  process.stderr.write("NCC quality gate requires Node.js 20, 21, or 22. Found " + process.versions.node + ".\n");
  process.exit(2);
}

const syntaxFiles = [
  "routes/ncc-card-routes.js",
  "routes/ncc-card-routes.test.js",
  "routes/ncc-device-enrollment.test.js",
  "routes/ncc-card-postgres.integration.test.js",
  "core/ncc-identity-proof.js",
  "core/ncc-identity-proof.test.js",
  "core/ncc-google-identity-proof.js",
  "core/ncc-google-identity-proof.test.js",
  "core/ncc-device-proof.js",
  "core/ncc-device-proof.test.js",
  "core/ncc-device-nonce-cleanup-worker.js",
  "core/ncc-device-nonce-cleanup-worker.test.js",
  "core/ncc-device-card-client-script.test.js",
  "routes/n-rendering-power.test.js",
  "routes/n-rendering-power-ui.test.js",
  "scripts/ncc-quality-gate.js",
  "../n-rendering-power.js"
];

const testGroups = [
  [
    "integrations/github-app-client.test.js",
    "routes/github-app.test.js",
    "routes/n-internet.test.js",
    "routes/ncc-card-routes.test.js",
    "routes/ncc-device-enrollment.test.js"
  ],
  ["routes/ncc-card-postgres.integration.test.js"],
  [
    "core/ncc-identity-proof.test.js",
    "core/ncc-google-identity-proof.test.js"
  ],
  ["core/ncc-device-card-client-script.test.js"],
  ["core/ncc-device-proof.test.js", "core/ncc-device-nonce-cleanup-worker.test.js"],
  ["routes/n-rendering-power.test.js", "routes/n-rendering-power-ui.test.js"]
];

function run(label, args) {
  process.stdout.write("\n=== " + label + " ===\n");
  const result = spawnSync(process.execPath, args, {
    cwd: backendRoot,
    env: testEnv,
    stdio: "inherit"
  });

  if (result.error) {
    process.stderr.write(label + " could not start: " + result.error.message + "\n");
    process.exit(1);
  }
  if (result.status !== 0) {
    process.stderr.write(label + " failed (exit " + result.status + ").\n");
    process.exit(result.status || 1);
  }
}

if (!process.env.NCC_POSTGRES_URL) {
  process.stderr.write(
    "NCC_POSTGRES_URL is required. Configure a disposable local/test PostgreSQL database; " +
    "the quality gate will not count a skipped database integration test as a pass.\n"
  );
  process.exit(2);
}

let testDatabaseUrl;
try {
  testDatabaseUrl = new URL(process.env.NCC_POSTGRES_URL);
} catch {
  process.stderr.write("NCC_POSTGRES_URL must be a valid PostgreSQL connection URL.\n");
  process.exit(2);
}

const allowedDatabaseHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
if (!["postgres:", "postgresql:"].includes(testDatabaseUrl.protocol) ||
    !allowedDatabaseHosts.has(testDatabaseUrl.hostname.toLowerCase())) {
  process.stderr.write(
    "Refusing to run database tests against a non-local host. Use a disposable local/CI PostgreSQL instance; " +
    "production and remote database URLs are blocked.\n"
  );
  process.exit(2);
}

// Do not pass unrelated CI or developer secrets into test child processes.
const testEnv = {
  PATH: process.env.PATH || "",
  HOME: process.env.HOME || "",
  USERPROFILE: process.env.USERPROFILE || "",
  TMP: process.env.TMP || "",
  TEMP: process.env.TEMP || "",
  SystemRoot: process.env.SystemRoot || "",
  WINDIR: process.env.WINDIR || "",
  CI: process.env.CI || "",
  NODE_ENV: "test",
  NCC_POSTGRES_URL: process.env.NCC_POSTGRES_URL
};

for (const dependency of ["express", "pg"]) {
  try {
    require.resolve(dependency, { paths: [backendRoot] });
  } catch {
    process.stderr.write(
      "Missing backend dependency: " + dependency +
      ". Install the existing lockfile dependencies with 'cd backend && npm ci --ignore-scripts'.\n"
    );
    process.exit(2);
  }
}

for (const file of syntaxFiles) {
  run("JavaScript syntax: " + file, ["--check", file]);
}

for (let i = 0; i < testGroups.length; i += 1) {
  run("NCC test group " + (i + 1) + "/" + testGroups.length, [
    "--test",
    ...testGroups[i]
  ]);
}

process.stdout.write(
  "\nNCC QUALITY GATE PASSED. Every configured syntax check and test group completed successfully.\n"
);
