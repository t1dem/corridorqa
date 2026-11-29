import assert from "node:assert/strict";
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
});
