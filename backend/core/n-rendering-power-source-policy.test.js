"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isPublicRoutableAddress,
  resolvePinnedHttpsTarget,
  createPinnedHttpsLookup
} = require("./n-rendering-power-source-policy");

test("public address policy rejects private, loopback, link-local, shared, documentation and reserved IPv4", () => {
  for (const address of [
    "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254",
    "172.16.0.1", "172.31.255.254", "192.0.0.8", "192.0.0.9", "192.0.0.10", "192.0.2.1",
    "192.88.99.1", "192.168.1.1", "198.18.0.1", "198.51.100.2",
    "203.0.113.5", "224.0.0.1", "255.255.255.255"
  ]) assert.equal(isPublicRoutableAddress(address), false, address);
  assert.equal(isPublicRoutableAddress("8.8.8.8"), true);
  assert.equal(isPublicRoutableAddress("1.1.1.1"), true);
});

test("public address policy admits global IPv6 and rejects local, mapped and documentation ranges", () => {
  assert.equal(isPublicRoutableAddress("2606:4700:4700::1111"), true);
  for (const address of ["::", "::1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "2001:db8::1", "2001::1", "2002::1", "3fff::1", "::ffff:8.8.8.8"]) {
    assert.equal(isPublicRoutableAddress(address), false, address);
  }
});

test("source resolver pins every DNS answer and rejects mixed public/private answers", async () => {
  let requestedHost;
  const target = await resolvePinnedHttpsTarget("https://github.com/org/repo.git", {
    lookup: async (host, options) => {
      requestedHost = host;
      assert.deepEqual(options, { all: true, verbatim: true });
      return [{ address: "140.82.112.4", family: 4 }, { address: "2606:50c0:8000::154", family: 6 }];
    }
  });
  assert.equal(requestedHost, "github.com");
  assert.equal(target.hostname, "github.com");
  assert.equal(target.port, 443);
  assert.equal(target.addresses.length, 2);
  await assert.rejects(() => resolvePinnedHttpsTarget("https://github.com/org/repo.git", {
    lookup: async () => [{ address: "140.82.112.4", family: 4 }, { address: "10.0.0.1", family: 4 }]
  }), error => error.code === "N_RP_SOURCE_ADDRESS_BLOCKED");
});

test("source resolver rejects unsafe schemes, credentials, unusual ports, query, fragments and internal names", async () => {
  for (const url of [
    "http://github.com/org/repo", "https://user:pass@github.com/org/repo",
    "https://github.com:8443/org/repo", "https://github.com/org/repo?token=x",
    "https://github.com/org/repo#fragment", "https://metadata.google.internal/repo",
    "https://service.internal/repo", "https://127.0.0.1/repo", "https://localhost/repo"
  ]) {
    await assert.rejects(() => resolvePinnedHttpsTarget(url, { lookup: async () => [{ address: "8.8.8.8", family: 4 }] }), error =>
      ["N_RP_SOURCE_URL_INVALID", "N_RP_SOURCE_URL_BLOCKED"].includes(error.code));
  }
});

test("pinned lookup never performs fresh DNS and rejects hostname or family substitution", async () => {
  const target = await resolvePinnedHttpsTarget("https://example.org/source", {
    lookup: async () => [{ address: "93.184.216.34", family: 4 }]
  });
  const lookup = createPinnedHttpsLookup(target);
  const result = await new Promise((resolve, reject) => lookup("example.org", {}, (error, address, family) => error ? reject(error) : resolve({ address, family })));
  assert.deepEqual(result, { address: "93.184.216.34", family: 4 });
  const absoluteNameResult = await new Promise((resolve, reject) =>
    lookup("example.org.", {}, (error, address, family) => error ? reject(error) : resolve({ address, family }))
  );
  assert.deepEqual(absoluteNameResult, { address: "93.184.216.34", family: 4 });
  const all = await new Promise((resolve, reject) => lookup("example.org", { all: true }, (error, addresses) => error ? reject(error) : resolve(addresses)));
  assert.deepEqual(all, [{ address: "93.184.216.34", family: 4 }]);
  await assert.rejects(() => new Promise((resolve, reject) => lookup("attacker.example", {}, error => error ? reject(error) : resolve())), error => error.code === "N_RP_SOURCE_PIN_MISMATCH");
  await assert.rejects(() => new Promise((resolve, reject) => lookup("example.org", { family: 6 }, error => error ? reject(error) : resolve())), error => error.code === "ENOTFOUND");
});

test("source resolver rejects malformed, mismatched-family and IPv6 special-purpose DNS answers", async () => {
  const unsafeAnswers = [
    [{ address: "8.8.8.8", family: 6 }],
    [{ address: "2606:4700:4700::1111", family: 4 }],
    [{ address: "2001:db8::1", family: 6 }],
    [{ address: "fe80::1", family: 6 }],
    [{ address: "not-an-ip-address", family: 4 }],
    [null],
    []
  ];
  for (const records of unsafeAnswers) {
    await assert.rejects(
      () => resolvePinnedHttpsTarget("https://github.com/org/repo.git", { lookup: async () => records }),
      error => error.code === "N_RP_SOURCE_ADDRESS_BLOCKED",
      JSON.stringify(records)
    );
  }
});

test("source resolver returns a stable DNS failure code when the resolver throws", async () => {
  await assert.rejects(
    () => resolvePinnedHttpsTarget("https://github.com/org/repo.git", {
      lookup: async () => { throw Object.assign(new Error("resolver detail must not escape"), { code: "EAI_AGAIN" }); }
    }),
    error => error.code === "N_RP_SOURCE_DNS_FAILED" && !error.message.includes("resolver detail")
  );
});

test("pinned lookup rejects forged private and mismatched-family targets", () => {
  for (const target of [
    { protocol: "https:", hostname: "github.com", addresses: [{ address: "10.0.0.1", family: 4 }] },
    { protocol: "https:", hostname: "github.com", addresses: [{ address: "8.8.8.8", family: 6 }] },
    { protocol: "https:", hostname: "github.com", addresses: [{ address: "2606:4700:4700::1111", family: 4 }] },
    { protocol: "https:", hostname: "not a hostname", addresses: [{ address: "8.8.8.8", family: 4 }] }
  ]) assert.throws(() => createPinnedHttpsLookup(target), /validated pinned HTTPS target/);
});

test("pinned lookup snapshots addresses so later caller mutation cannot change the pin", async () => {
  const addresses = [{ address: "93.184.216.34", family: 4 }];
  const lookup = createPinnedHttpsLookup({ protocol: "https:", hostname: "example.org", addresses });
  addresses[0].address = "10.0.0.1";
  addresses.push({ address: "127.0.0.1", family: 4 });
  const result = await new Promise((resolve, reject) =>
    lookup("example.org", {}, (error, address, family) =>
      error ? reject(error) : resolve({ address, family })));
  assert.deepEqual(result, { address: "93.184.216.34", family: 4 });
});

test("pinned lookup constructor normalizes a trailing-dot hostname consistently", async () => {
  const lookup = createPinnedHttpsLookup({
    protocol: "https:",
    hostname: "example.org.",
    addresses: [{ address: "93.184.216.34", family: 4 }]
  });
  const result = await new Promise((resolve, reject) =>
    lookup("example.org.", {}, (error, address, family) =>
      error ? reject(error) : resolve({ address, family })));
  assert.deepEqual(result, { address: "93.184.216.34", family: 4 });
});


test("source resolver rejects scoped IPv6 DNS answers and duplicate addresses", async () => {
  for (const records of [
    [{ address: "2606:4700:4700::1111%eth0", family: 6 }],
    [{ address: "8.8.8.8", family: 4 }, { address: "8.8.8.8", family: 4 }]
  ]) {
    await assert.rejects(
      () => resolvePinnedHttpsTarget("https://github.com/org/repo.git", { lookup: async () => records }),
      error => error.code === "N_RP_SOURCE_ADDRESS_BLOCKED"
    );
  }
});

test("source resolver rejects DNS record accessors, symbols, extra fields and sparse arrays without invoking getters", async () => {
  let getterCalls = 0;
  const accessor = { family: 4 };
  Object.defineProperty(accessor, "address", { enumerable: true, get() { getterCalls += 1; return "8.8.8.8"; } });
  const symbolRecord = { address: "8.8.8.8", family: 4, [Symbol("hidden")]: true };
  const extraRecord = { address: "8.8.8.8", family: 4, hostname: "attacker" };
  const sparse = new Array(1);
  for (const records of [[accessor], [symbolRecord], [extraRecord], sparse]) {
    await assert.rejects(
      () => resolvePinnedHttpsTarget("https://github.com/org/repo.git", { lookup: async () => records }),
      error => error.code === "N_RP_SOURCE_ADDRESS_BLOCKED"
    );
  }
  assert.equal(getterCalls, 0);
});

test("pinned lookup rejects accessor-backed and symbol-bearing address records", () => {
  let getterCalls = 0;
  const accessor = { family: 4 };
  Object.defineProperty(accessor, "address", { enumerable: true, get() { getterCalls += 1; return "8.8.8.8"; } });
  assert.throws(() => createPinnedHttpsLookup({ protocol: "https:", hostname: "example.org", addresses: [accessor] }), /validated pinned HTTPS target/);
  assert.throws(() => createPinnedHttpsLookup({
    protocol: "https:", hostname: "example.org",
    addresses: [{ address: "8.8.8.8", family: 4, [Symbol("hidden")]: true }]
  }), /validated pinned HTTPS target/);
  assert.equal(getterCalls, 0);
});


test("pinned lookup rejects accessor-backed target metadata without invoking getters", () => {
  let getterCalls = 0;
  const target = { protocol: "https:", addresses: [{ address: "8.8.8.8", family: 4 }] };
  Object.defineProperty(target, "hostname", { enumerable: true, get() { getterCalls += 1; return "example.org"; } });
  assert.throws(() => createPinnedHttpsLookup(target), /validated pinned HTTPS target/);
  const sparse = new Array(1);
  assert.throws(() => createPinnedHttpsLookup({ protocol: "https:", hostname: "example.org", addresses: sparse }), /validated pinned HTTPS target/);
  assert.throws(() => createPinnedHttpsLookup({
    protocol: "https:", hostname: "service.internal", addresses: [{ address: "8.8.8.8", family: 4 }]
  }), /validated pinned HTTPS target/);
  assert.equal(getterCalls, 0);
});
