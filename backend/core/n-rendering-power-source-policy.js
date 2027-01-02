"use strict";

const dns = require("node:dns").promises;
const { isIP } = require("node:net");

function ipv4Bytes(address) {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map(Number);
  if (bytes.some((value, index) => !/^\d{1,3}$/.test(parts[index]) || value < 0 || value > 255)) return null;
  return bytes;
}

function isPublicIPv4(address) {
  const b = ipv4Bytes(address);
  if (!b) return false;
  const [a, c, d] = b;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && c >= 64 && c <= 127) return false;
  if (a === 169 && c === 254) return false;
  if (a === 172 && c >= 16 && c <= 31) return false;
  if (a === 192 && c === 0) return false; // Entire IETF protocol-assignment block is excluded, including globally reachable exceptions.
  if (a === 192 && c === 88 && d === 99) return false;
  if (a === 192 && c === 168) return false;
  if (a === 198 && (c === 18 || c === 19)) return false;
  if (a === 198 && c === 51 && d === 100) return false;
  if (a === 203 && c === 0 && d === 113) return false;
  return true;
}

function parseIPv6(address) {
  // Scoped IPv6 literals are interface-local identifiers, never valid public DNS pins.
  if (typeof address !== "string" || address.includes("%")) return null;
  let value = address.toLowerCase();
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    const v4 = ipv4Bytes(value.slice(lastColon + 1));
    if (!v4) return null;
    value = value.slice(0, lastColon) + ":" + ((v4[0] << 8) | v4[1]).toString(16) + ":" + ((v4[2] << 8) | v4[3]).toString(16);
  }
  if ((value.match(/::/g) || []).length > 1) return null;
  const halves = value.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8 || groups.some(group => !/^[a-f0-9]{1,4}$/.test(group))) return null;
  return groups.map(group => Number.parseInt(group, 16));
}

function isPublicIPv6(address) {
  const groups = parseIPv6(address);
  if (!groups) return false;
  const first = groups[0];
  // Only globally allocated unicast space is admitted. This intentionally rejects
  // ULA, link-local, multicast, mapped, transition and unspecified ranges.
  if (first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2001 && (groups[1] <= 0x01ff || groups[1] === 0x0db8)) return false; // IANA special-purpose and documentation
  if (first === 0x2002) return false; // 6to4 transition
  if (first === 0x3fff && groups[1] <= 0x0fff) return false; // documentation prefix
  return true;
}

function isPublicRoutableAddress(address) {
  const family = isIP(String(address || ""));
  if (family === 4) return isPublicIPv4(address);
  if (family === 6) return isPublicIPv6(address);
  return false;
}

async function resolvePinnedHttpsTarget(input, { lookup = dns.lookup } = {}) {
  let url;
  try { url = new URL(input); } catch { throw Object.assign(new Error("Repository source URL is invalid."), { code: "N_RP_SOURCE_URL_INVALID" }); }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search ||
      !hostname || isIP(hostname) !== 0 || (url.port && url.port !== "443") ||
      !hostname.includes(".") || !hostname.split(".").every(label => label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) ||
      hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") ||
      hostname.endsWith(".internal") || hostname.endsWith(".test") || hostname.endsWith(".invalid") ||
      hostname.endsWith(".example") || hostname.endsWith(".onion") || hostname.endsWith(".arpa")) {
    throw Object.assign(new Error("Source checkout permits only credential-free public HTTPS URLs on the default TLS port."), { code: "N_RP_SOURCE_URL_BLOCKED" });
  }
  let records;
  try { records = await lookup(hostname, { all: true, verbatim: true }); }
  catch { throw Object.assign(new Error("Source hostname could not be resolved safely."), { code: "N_RP_SOURCE_DNS_FAILED" }); }
  const validDnsRecords = Array.isArray(records) && records.length > 0 && records.length <= 32 &&
    records.every((record, index) => {
      try {
        if (!Object.prototype.hasOwnProperty.call(records, index) || !record || typeof record !== "object" || Array.isArray(record)) return false;
        const prototype = Object.getPrototypeOf(record);
        if (prototype !== Object.prototype && prototype !== null) return false;
        if (Object.getOwnPropertySymbols(record).length) return false;
        const keys = Object.getOwnPropertyNames(record);
        if (keys.some(key => key !== "address" && key !== "family")) return false;
        const address = Object.getOwnPropertyDescriptor(record, "address");
        const family = Object.getOwnPropertyDescriptor(record, "family");
        if (!address || !family || !("value" in address) || !("value" in family)) return false;
        return typeof address.value === "string" && !address.value.includes("%") &&
          isPublicRoutableAddress(address.value) && [4, 6].includes(family.value) &&
          isIP(address.value) === family.value;
      } catch { return false; }
    });
  if (!validDnsRecords) {
    throw Object.assign(new Error("Source hostname resolves to a non-public or invalid address; checkout is blocked."), { code: "N_RP_SOURCE_ADDRESS_BLOCKED" });
  }
  const uniqueAddresses = new Set(records.map(record => record.address));
  if (uniqueAddresses.size !== records.length) {
    throw Object.assign(new Error("Source hostname returned duplicate DNS addresses."), { code: "N_RP_SOURCE_ADDRESS_BLOCKED" });
  }
  const addresses = Object.freeze(records.map(record => Object.freeze({ address: record.address, family: record.family })));
  return Object.freeze({
    protocol: "https:",
    hostname,
    port: 443,
    pathname: url.pathname,
    sourceUrl: url.toString(),
    addresses
  });
}

function createPinnedHttpsLookup(target) {
  let targetRecordValid = false;
  try {
    if (target && typeof target === "object" && !Array.isArray(target)) {
      const prototype = Object.getPrototypeOf(target);
      const keys = Object.getOwnPropertyNames(target);
      targetRecordValid = (prototype === Object.prototype || prototype === null) &&
        Object.getOwnPropertySymbols(target).length === 0 &&
        keys.every(key => ["protocol", "hostname", "port", "pathname", "sourceUrl", "addresses"].includes(key)) &&
        ["protocol", "hostname", "addresses"].every(key => {
          const descriptor = Object.getOwnPropertyDescriptor(target, key);
          return !!descriptor && "value" in descriptor;
        }) &&
        keys.every(key => {
          const descriptor = Object.getOwnPropertyDescriptor(target, key);
          return !!descriptor && "value" in descriptor;
        });
    }
  } catch { targetRecordValid = false; }
  const candidateHostname = targetRecordValid && typeof target.hostname === "string"
    ? target.hostname.toLowerCase().replace(/\\.$/, "")
    : "";
  const blockedSuffixes = [".localhost", ".local", ".internal", ".test", ".invalid", ".example", ".onion", ".arpa"];
  if (!targetRecordValid || target.protocol !== "https:" ||
      (target.port !== undefined && target.port !== 443) ||
      !candidateHostname || isIP(candidateHostname) !== 0 ||
      candidateHostname === "localhost" || blockedSuffixes.some(suffix => candidateHostname.endsWith(suffix)) ||
      !candidateHostname.includes(".") ||
      !candidateHostname.split(".").every(label =>
        label.length > 0 && label.length <= 63 &&
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) ||
      !Array.isArray(target.addresses) || !target.addresses.length ||
      target.addresses.length > 32 ||
      target.addresses.some((item, index) => {
        if (!Object.prototype.hasOwnProperty.call(target.addresses, index)) return true;
        try {
          if (!item || typeof item !== "object" || Array.isArray(item)) return true;
          const prototype = Object.getPrototypeOf(item);
          if (prototype !== Object.prototype && prototype !== null) return true;
          if (Object.getOwnPropertySymbols(item).length) return true;
          const keys = Object.getOwnPropertyNames(item);
          if (keys.some(key => key !== "address" && key !== "family")) return true;
          const address = Object.getOwnPropertyDescriptor(item, "address");
          const family = Object.getOwnPropertyDescriptor(item, "family");
          return !address || !family || !("value" in address) || !("value" in family) ||
            typeof address.value !== "string" || address.value.includes("%") ||
            ![4, 6].includes(family.value) || isIP(address.value) !== family.value ||
            !isPublicRoutableAddress(address.value);
        } catch { return true; }
      })) {
    throw new TypeError("A validated pinned HTTPS target is required.");
  }
  // Copy and freeze the admitted addresses so callers cannot mutate the pin
  // after lookup construction and silently redirect the connection.
  const hostname = candidateHostname;
  const addresses = Object.freeze(target.addresses.map(item =>
    Object.freeze({ address: item.address, family: item.family })));
  return function pinnedLookup(requestedHostname, options, callback) {
    if (typeof options === "function") { callback = options; options = {}; }
    if (typeof callback !== "function") throw new TypeError("DNS lookup callback is required.");
    if (String(requestedHostname || "").toLowerCase().replace(/\.$/, "") !== hostname) {
      return queueMicrotask(() => callback(Object.assign(new Error("Pinned source lookup hostname mismatch."), { code: "N_RP_SOURCE_PIN_MISMATCH" })));
    }
    const family = Number(options?.family) || 0;
    const selected = family ? addresses.filter(item => item.family === family) : addresses;
    if (!selected.length) return queueMicrotask(() => callback(Object.assign(new Error("No pinned address matches the requested IP family."), { code: "ENOTFOUND" })));
    if (options?.all === true) return queueMicrotask(() => callback(null, selected.map(item => ({ address: item.address, family: item.family }))));
    const item = selected[0];
    return queueMicrotask(() => callback(null, item.address, item.family));
  };
}

module.exports = { isPublicRoutableAddress, resolvePinnedHttpsTarget, createPinnedHttpsLookup };
