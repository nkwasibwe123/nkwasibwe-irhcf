"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { fetchPinnedHttpsSource } = require("./n-rendering-power-source-transport");

function fakeRequest(responses, seen) {
  return (options, callback) => {
    seen.push(options);
    const request = new EventEmitter();
    request.setTimeout = () => {};
    request.destroy = error => request.emit("error", error);
    request.end = () => {
      const next = responses.shift();
      queueMicrotask(() => {
        const response = new EventEmitter();
        response.statusCode = next.statusCode;
        response.headers = next.headers || {};
        response.resume = () => {};
        callback(response);
        if (next.body !== undefined) response.emit("data", Buffer.from(next.body));
        response.emit("end");
      });
    };
    return request;
  };
}

test("pinned source transport enforces TLS verification and returns bounded response bytes", async () => {
  const seen = [];
  const result = await fetchPinnedHttpsSource("https://example.org/archive", {
    resolveTarget: async input => ({
      sourceUrl: input, hostname: "example.org", protocol: "https:",
      addresses: [{ address: "93.184.216.34", family: 4 }]
    }),
    requestImpl: fakeRequest([{ statusCode: 200, body: "archive" }], seen)
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.toString(), "archive");
  assert.equal(seen[0].hostname, "example.org");
  assert.equal(seen[0].servername, "example.org");
  assert.equal(seen[0].rejectUnauthorized, true);
  assert.equal(seen[0].minVersion, "TLSv1.2");
  assert.equal(typeof seen[0].lookup, "function");
  const pinned = await new Promise((resolve, reject) =>
    seen[0].lookup("example.org", {}, (error, address) => error ? reject(error) : resolve(address)));
  assert.equal(pinned, "93.184.216.34");
});

test("each redirect is independently resolved and receives a new pinned lookup", async () => {
  const seen = [];
  const resolved = [];
  const result = await fetchPinnedHttpsSource("https://example.org/start", {
    resolveTarget: async input => {
      resolved.push(input);
      const hostname = new URL(input).hostname;
      return {
        sourceUrl: input, hostname, protocol: "https:",
        addresses: [{ address: hostname === "example.org" ? "93.184.216.34" : "1.1.1.1", family: 4 }]
      };
    },
    requestImpl: fakeRequest([
      { statusCode: 302, headers: { location: "https://cdn.example.net/archive" } },
      { statusCode: 200, body: "ok" }
    ], seen)
  });
  assert.equal(result.body.toString(), "ok");
  assert.deepEqual(resolved, ["https://example.org/start", "https://cdn.example.net/archive"]);
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0].lookup, seen[1].lookup);
  const secondAddress = await new Promise((resolve, reject) =>
    seen[1].lookup("cdn.example.net", {}, (error, address) => error ? reject(error) : resolve(address)));
  assert.equal(secondAddress, "1.1.1.1");
});

test("source transport rejects credential headers, unsupported methods and unsafe limits", async () => {
  const resolveTarget = async () => {
    throw new Error("must not resolve");
  };
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org", { headers: { "x-api-key": "secret" }, resolveTarget }),
    error => error.code === "N_RP_SOURCE_HEADERS_INVALID"
  );
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org", { method: "POST", resolveTarget }),
    error => error.code === "N_RP_SOURCE_METHOD_BLOCKED"
  );
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org", { maxBytes: 0, resolveTarget }),
    error => error.code === "N_RP_SOURCE_LIMIT_INVALID"
  );
});

test("source transport rejects accessor, symbol, duplicate-case and newline header records without getters", async () => {
  const resolveTarget = async () => { throw new Error("must not resolve"); };
  let getterCalls = 0;
  const accessorHeaders = {};
  Object.defineProperty(accessorHeaders, "x-build-label", {
    enumerable: true,
    get() { getterCalls += 1; return "unsafe"; }
  });
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org", { headers: accessorHeaders, resolveTarget }),
    error => error.code === "N_RP_SOURCE_HEADERS_INVALID"
  );
  assert.equal(getterCalls, 0);
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org", {
      headers: { "x-safe": "yes", [Symbol("hidden")]: "blocked" }, resolveTarget
    }),
    error => error.code === "N_RP_SOURCE_HEADERS_INVALID"
  );
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org", {
      headers: { "X-Trace": "one", "x-trace": "two" }, resolveTarget
    }),
    error => error.code === "N_RP_SOURCE_HEADERS_INVALID"
  );
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org", {
      headers: { "x-label": "ok\\r\\nInjected: yes" }, resolveTarget
    }),
    error => error.code === "N_RP_SOURCE_HEADERS_INVALID"
  );
});

test("source transport rejects excessive declared content length before reading body", async () => {
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org/archive", {
      maxBytes: 4,
      resolveTarget: async input => ({
        sourceUrl: input, hostname: "example.org", protocol: "https:",
        addresses: [{ address: "93.184.216.34", family: 4 }]
      }),
      requestImpl: fakeRequest([{ statusCode: 200, headers: { "content-length": "100" }, body: "ignored" }], [])
    }),
    error => error.code === "N_RP_SOURCE_RESPONSE_TOO_LARGE"
  );
});

test("source transport rejects response streams that close before completion", async () => {
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org/archive", {
      resolveTarget: async input => ({
        sourceUrl: input, hostname: "example.org", protocol: "https:",
        addresses: [{ address: "93.184.216.34", family: 4 }]
      }),
      requestImpl: (options, callback) => {
        const request = new EventEmitter();
        request.setTimeout = () => {};
        request.destroy = error => request.emit("error", error);
        request.end = () => queueMicrotask(() => {
          const response = new EventEmitter();
          response.statusCode = 200;
          response.headers = {};
          response.complete = false;
          response.resume = () => {};
          callback(response);
          response.emit("data", Buffer.from("partial"));
          response.emit("close");
        });
        return request;
      }
    }),
    error => error.code === "N_RP_SOURCE_RESPONSE_TRUNCATED"
  );
});

test("source transport rejects ambiguous and malformed Content-Length headers", async () => {
  const resolveTarget = async input => ({
    sourceUrl: input, hostname: "example.org", protocol: "https:",
    addresses: [{ address: "93.184.216.34", family: 4 }]
  });
  for (const contentLength of [["2", "3"], "2,3", "not-a-number", "999999999999999999999999999999999999999"]) {
    await assert.rejects(
      () => fetchPinnedHttpsSource("https://example.org/archive", {
        maxBytes: 10,
        resolveTarget,
        requestImpl: fakeRequest([{ statusCode: 200, headers: { "content-length": contentLength }, body: "ok" }], [])
      }),
      error => error.code === "N_RP_SOURCE_RESPONSE_TOO_LARGE"
    );
  }
});

test("source transport rejects oversized response bodies", async () => {
  const seen = [];
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org/archive", {
      maxBytes: 3,
      resolveTarget: async input => ({
        sourceUrl: input, hostname: "example.org", protocol: "https:",
        addresses: [{ address: "93.184.216.34", family: 4 }]
      }),
      requestImpl: fakeRequest([{ statusCode: 200, body: "oversized" }], seen)
    }),
    error => error.code === "N_RP_SOURCE_RESPONSE_TOO_LARGE"
  );
});

test("source transport fails closed on redirect limit and abort signal", async () => {
  const seen = [];
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org/start", {
      maxRedirects: 0,
      resolveTarget: async input => ({
        sourceUrl: input, hostname: "example.org", protocol: "https:",
        addresses: [{ address: "93.184.216.34", family: 4 }]
      }),
      requestImpl: fakeRequest([{ statusCode: 302, headers: { location: "/next" } }], seen)
    }),
    error => error.code === "N_RP_SOURCE_REDIRECT_LIMIT"
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org/start", { signal: controller.signal }),
    error => error.code === "N_RP_SOURCE_REQUEST_ABORTED"
  );
});

test("source transport bounds DNS resolution even when the resolver never settles", async () => {
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org/archive", {
      timeoutMs: 1000,
      resolveTarget: () => new Promise(() => {})
    }),
    error => error.code === "N_RP_SOURCE_TIMEOUT"
  );
});

test("source transport cancels an in-flight target resolution", async () => {
  const controller = new AbortController();
  const pending = fetchPinnedHttpsSource("https://example.org/archive", {
    signal: controller.signal,
    resolveTarget: () => new Promise(() => {})
  });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(
    () => pending,
    error => error.code === "N_RP_SOURCE_REQUEST_ABORTED"
  );
});

test("source transport applies an absolute timeout even when the request never responds", async () => {
  await assert.rejects(
    () => fetchPinnedHttpsSource("https://example.org/archive", {
      timeoutMs: 1000,
      resolveTarget: async input => ({
        sourceUrl: input, hostname: "example.org", protocol: "https:",
        addresses: [{ address: "93.184.216.34", family: 4 }]
      }),
      requestImpl: () => {
        const request = new EventEmitter();
        request.setTimeout = () => {};
        request.destroy = error => request.emit("error", error);
        request.end = () => {};
        return request;
      }
    }),
    error => error.code === "N_RP_SOURCE_TIMEOUT"
  );
});
