import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { test } from "node:test";
import { parseBaselineUrl, runDatacenterBaselineProbe } from "../src/lib/x402-client";

test("baseline URL validation accepts public URLs and rejects private or local hosts", () => {
  assert.equal(parseBaselineUrl("https://example.com:443/#details").href, "https://example.com/");
  for (const target of [
    "http://127.0.0.1/",
    "https://2130706433/",
    "https://[::1]/",
    "https://169.254.169.254/",
    "https://service.local/",
    "https://example.com:8443/",
    "https://name:password@example.com/",
  ]) {
    assert.throws(() => parseBaselineUrl(target), target);
  }
});

test("baseline probe does not follow redirects, caps the page prefix, and keeps short pages intact", async (t) => {
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Cloudflare-Workers" } });
  t.after(() => {
    if (navigator) Object.defineProperty(globalThis, "navigator", navigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  });
  const encode = new TextEncoder();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    type: "bytes",
    start(controller) {
      controller.enqueue(encode.encode(`<html><head><title>Public shop</title></head><body>${"R".repeat(40_000)}`));
      controller.enqueue(encode.encode("$".repeat(50_000)));
    },
    cancel() {
      cancelled = true;
    },
  });
  const headers = { "content-type": "text/html; charset=utf-8", "content-encoding": "identity" };
  let calls = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    calls++;
    assert.equal(init?.redirect, "manual");
    assert.ok(init?.signal instanceof AbortSignal);
    if (calls === 1) return new Response(stream, { status: 200, headers });
    if (calls === 3) return new Response(null, { status: 302, headers: { Location: "/next" } });
    const shortHtml = "<html><head><title>Short page</title></head></html>";
    const shortStream = new ReadableStream<Uint8Array>({
      type: "bytes",
      start(controller) {
        controller.enqueue(encode.encode(shortHtml));
        controller.close();
      },
    });
    return new Response(shortStream, { status: 200, headers });
  });

  const probe = await runDatacenterBaselineProbe("https://public.example.com/");
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(probe.reachable, true);
  assert.equal(probe.httpStatus, 200);
  assert.equal(probe.pageTitle, "Public shop");
  assert.equal(probe.contentLength, 65_536);
  assert.equal(cancelled, true);

  const shortProbe = await runDatacenterBaselineProbe("https://public.example.com/short");
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(shortProbe.pageTitle, "Short page");
  assert.equal(shortProbe.contentLength, "<html><head><title>Short page</title></head></html>".length);

  const redirectProbe = await runDatacenterBaselineProbe("https://public.example.com/redirect");
  assert.equal(redirectProbe.httpStatus, 302);
  assert.equal(fetch.mock.callCount(), 3);
});

test("the Node probe rejects a mixed public and private DNS answer before opening a connection", async (t) => {
  const lookup = t.mock.method(dns, "lookup", async () => [
    { address: "93.184.215.14", family: 4 },
    { address: "::1", family: 6 },
  ]);
  const request = t.mock.method(https, "request", () => { throw new Error("Unexpected connection"); });

  const probe = await runDatacenterBaselineProbe("https://public.example.com/");
  assert.equal(probe.httpStatus, null);
  assert.match(probe.error ?? "", /blocked by SSRF policy/);
  assert.deepEqual(lookup.mock.calls[0]?.arguments, ["public.example.com", { all: true }]);
  assert.equal(request.mock.callCount(), 0);
});

test("the Node probe uses the validated address and reads only the bounded HTML prefix", async (t) => {
  const address = { address: "93.184.215.14", family: 4 };
  const lookup = t.mock.method(dns, "lookup", async () => [address]);
  const response = Object.assign(Readable.from([
    Buffer.from("<title>Public shop</title>"),
    Buffer.alloc(70_000, "x"),
  ]), { statusCode: 200, headers: { "content-type": "text/html" } });
  const request = t.mock.method(https, "request", (
    url: URL, options: { lookup: LookupFunction; agent: boolean }, resolve: (response: IncomingMessage) => void,
  ) => {
    assert.equal(url.hostname, "public.example.com");
    assert.equal(options.agent, false);
    options.lookup(url.hostname, { all: true }, (error, addresses) => {
      assert.equal(error, null);
      assert.deepEqual(addresses, [address]);
    });
    return Object.assign(new EventEmitter(), { end: () => resolve(response as IncomingMessage) });
  });

  const probe = await runDatacenterBaselineProbe("https://public.example.com/");
  assert.equal(probe.httpStatus, 200);
  assert.equal(probe.pageTitle, "Public shop");
  assert.equal(probe.contentLength, 65_536);
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(request.mock.callCount(), 1);
});
