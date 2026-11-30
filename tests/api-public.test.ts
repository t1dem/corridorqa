import assert from "node:assert/strict";
import { test } from "node:test";
import { GET as getCorridors } from "../src/app/api/corridors/route";
import { POST as precheck } from "../src/app/api/precheck/route";

function htmlResponse(html: string) {
  const stream = new ReadableStream<Uint8Array>({
    type: "bytes",
    start(controller) {
      controller.enqueue(new TextEncoder().encode(html));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "content-encoding": "identity" },
  });
}

function precheckRequest() {
  return new Request("https://example.com/api/precheck", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetUrl: "https://public.example.com/", includeX402Quote: false }),
  });
}

test("corridor quotes reject amounts outside the product range before any upstream fetch", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Invalid amount reached an upstream API"));
  for (const amount of ["10.000001", "1000", "9".repeat(30)]) {
    const response = await getCorridors(new Request(`https://example.com/api/corridors?amount=${amount}`));
    assert.equal(response.status, 400);
    const body = await response.json() as { error?: string };
    assert.equal(body.error, "Enter one positive USD₮ amount up to 10 with up to six decimal places.");
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("corridor quote responses carry a short shared edge cache lifetime", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    data: {
      status: "preview",
      sellAmount: "1200000",
      buyAmount: "1200000",
      takerPays: "1200000",
      feeAmount: "0",
    },
  }));

  const response = await getCorridors(new Request("https://example.com/api/corridors?amount=1.20"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, s-maxage=15, stale-while-revalidate=30");
  const body = await response.json() as { corridors: Array<{ status: string }> };
  assert.ok(body.corridors.length > 0);
  assert.ok(body.corridors.every((quote) => quote.status === "preview"));
});

test("precheck rejects oversized JSON before any upstream fetch", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Oversized precheck reached an upstream API"));
  const request = new Request("https://example.com/api/precheck", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: " ".repeat(16_385),
  });

  assert.equal((await precheck(request)).status, 413);
  assert.equal(fetch.mock.callCount(), 0);
});

test("precheck shares one in-flight baseline probe for identical targets", async (t) => {
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Cloudflare-Workers" } });
  t.after(() => {
    if (navigator) Object.defineProperty(globalThis, "navigator", navigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  });
  let calls = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    await gate;
    return htmlResponse("<html><head><title>Public shop</title></head></html>");
  });

  const first = precheck(precheckRequest());
  const second = precheck(precheckRequest());
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const [firstResponse, secondResponse] = await Promise.all([first, second]);

  assert.equal(firstResponse.status, 200);
  assert.equal(secondResponse.status, 200);
  assert.equal(calls, 1);
});
