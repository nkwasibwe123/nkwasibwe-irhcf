"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { getNInternetStatus, configuredTransport, inspectGatewayUrl, inspectDnsResolver, inspectCacheDirectory } = require("./n-internet");

test("N-Internet defaults to safe, disabled and unverified state", () => {
  const status = getNInternetStatus({ env: {}, now: () => new Date("2026-12-29T10:00:00.000Z") });
  assert.equal(status.overallState, "foundation_only");
  assert.equal(status.networkForwardingActive, false);
  assert.equal(status.transports.wireguard.enabled, false);
  assert.equal(status.transports.wireguard.verified, false);
  assert.equal(status.phoneOffExecution.state, "not_verified");
  assert.equal(status.publicInternetGateway.configured, false);
});

test("configuration flags never claim a transport is verified", () => {
  assert.equal(configuredTransport("wireguard", { N_INTERNET_WIREGUARD_ENABLED: "true" }), true);
  const status = getNInternetStatus({ env: { N_INTERNET_WIREGUARD_ENABLED: "true" } });
  assert.equal(status.transports.wireguard.state, "configured_unverified");
  assert.equal(status.transports.wireguard.verified, false);
  assert.equal(status.networkForwardingActive, false);
});

test("unknown or unsafe flag values remain disabled", () => {
  assert.equal(configuredTransport("mesh", { N_INTERNET_MESH_ENABLED: "perhaps" }), false);
  assert.equal(configuredTransport("unknown", { N_INTERNET_MESH_ENABLED: "true" }), false);
});

test("optional service configuration is reported without exposing values", () => {
  const status = getNInternetStatus({
    env: {
      N_INTERNET_GATEWAY_URL: "https://example.invalid",
      N_INTERNET_DNS_RESOLVER: "10.0.0.1",
      N_INTERNET_CACHE_DIR: "/var/cache/n-internet"
    }
  });
  assert.equal(status.publicInternetGateway.configured, true);
  assert.equal(status.privateDns.configured, true);
  assert.equal(status.edgeCache.configured, true);
  assert.equal(JSON.stringify(status).includes("example.invalid"), false);
});

test("worker supervisor health is exposed without claiming phone-off autonomy", () => {
  const status = getNInternetStatus({
    env: {},
    workerSupervisorState: {
      running: true,
      lastCheckAt: "2026-12-29T10:30:00.000Z",
      workers: [
        {
          name: "task-engine",
          failures: 0,
          restarts: 1,
          lastStartedAt: "2026-12-29T10:00:00.000Z",
          workerState: { running: true }
        }
      ]
    }
  });
  assert.equal(status.processWorkers.supervisorRunning, true);
  assert.equal(status.processWorkers.workers[0].name, "task-engine");
  assert.equal(status.processWorkers.workers[0].running, true);
  assert.equal(status.phoneOffExecution.independentlyVerified, false);
  assert.equal(status.phoneOffExecution.state, "not_verified");
});

test("gateway, DNS and cache configuration are syntactically validated without network access",()=>{
  assert.deepEqual(inspectGatewayUrl("https://gateway.example"),{configured:true,valid:true});
  assert.deepEqual(inspectGatewayUrl("http://gateway.example"),{configured:true,valid:false});
  assert.deepEqual(inspectGatewayUrl("https://user:password@gateway.example"),{configured:true,valid:false});
  assert.deepEqual(inspectGatewayUrl("https://gateway.example/path?token=secret"),{configured:true,valid:false});
  assert.deepEqual(inspectDnsResolver("10.0.0.1"),{configured:true,valid:true});
  assert.deepEqual(inspectDnsResolver("[2001:4860:4860::8888]:853"),{configured:true,valid:true});
  assert.deepEqual(inspectDnsResolver("resolver.example:853"),{configured:true,valid:true});
  assert.deepEqual(inspectDnsResolver("resolver.example/path"),{configured:true,valid:false});
  assert.deepEqual(inspectDnsResolver("resolver.example:99999"),{configured:true,valid:false});
  assert.deepEqual(inspectCacheDirectory("/var/cache/n-internet"),{configured:true,valid:true});
  assert.deepEqual(inspectCacheDirectory("relative/cache"),{configured:true,valid:false});
  assert.deepEqual(inspectCacheDirectory("/var/cache/../etc"),{configured:true,valid:false});
});

test("N-Internet reports invalid configuration without enabling forwarding",()=>{
  const status=getNInternetStatus({env:{
    N_INTERNET_GATEWAY_URL:"http://gateway.example",
    N_INTERNET_DNS_RESOLVER:"resolver.example:99999",
    N_INTERNET_CACHE_DIR:"relative/cache"
  }});
  assert.equal(status.publicInternetGateway.state,"invalid_configuration");
  assert.equal(status.privateDns.state,"invalid_configuration");
  assert.equal(status.edgeCache.state,"invalid_configuration");
  assert.equal(status.networkForwardingActive,false);
  assert.equal(status.publicInternetGateway.verified,false);
  assert.equal(status.privateDns.verified,false);
  assert.equal(status.edgeCache.verified,false);
});
