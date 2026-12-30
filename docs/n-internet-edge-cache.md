# N-Internet Edge Cache Foundation

This module is the first offline-first data-plane building block. It is a local,
content-addressed cache; it does not create an Internet connection or fetch remote
URLs. A cache hit can serve already-cached bytes while upstream connectivity is
unavailable. A cache miss still needs a reachable source or gateway.

## API

Create the cache with an absolute, private directory:

```js
const { createNInternetEdgeCache } = require("./backend/core/n-internet-edge-cache");
const cache = createNInternetEdgeCache({
  directory: process.env.N_INTERNET_CACHE_DIR,
  maxObjectBytes: 2 * 1024 * 1024,
  defaultTtlMs: 60 * 60 * 1000
});
await cache.initialize();
const stored = await cache.put(Buffer.from("content"), {
  contentType: "application/octet-stream",
  ttlMs: 3600000
});
const hit = await cache.get(stored.sha256);
```

- Objects are addressed by SHA-256; reads verify the digest and byte count.
- Files are created with restrictive permissions and atomic temporary-file renames.
- TTL is bounded to 30 days; object size is bounded to 64 MiB by configuration.
- Invalid or expired entries fail closed and are removed.
- No arbitrary URL fetcher is included, preventing this module from becoming an
  SSRF-capable proxy.
- `stats()` reports local object count and bytes only; it does not claim upstream
  bandwidth savings without traffic measurements.

## Current limits

This is a single-node filesystem cache foundation, not a distributed cache.
It has no global quota/eviction scheduler yet, no encryption-at-rest guarantee,
no peer replication, and no HTTP route integration. Production use requires
private storage, disk-capacity monitoring, eviction, backup/restore policy,
and real-node offline/online tests. It cannot supply uncached public Internet
content without an upstream gateway.
