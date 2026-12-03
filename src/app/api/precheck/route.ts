import { NextResponse } from "next/server";
import { z } from "zod";
import {
  MAX_BASELINE_URL_LENGTH,
  parseBaselineUrl,
  readChainstackX402Quote,
  runDatacenterBaselineProbe,
} from "@/lib/x402-client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 16_384;
const baselinesInFlight = new Map<string, ReturnType<typeof runDatacenterBaselineProbe>>();
const PrecheckSchema = z.object({
  targetUrl: z.string().max(MAX_BASELINE_URL_LENGTH),
  includeX402Quote: z.boolean().optional().default(true),
}).strict();

export async function POST(request: Request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return NextResponse.json({ error: "Send an application/json request." }, { status: 415 });
  }
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Precheck request is too large." }, { status: 413 });
  }

  const reader = request.body?.getReader();
  if (!reader) return NextResponse.json({ error: "Enter a target URL." }, { status: 400 });
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3_000)]);
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });

  let input: unknown;
  try {
    const bytes = Buffer.alloc(MAX_BODY_BYTES);
    let size = 0;
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > MAX_BODY_BYTES) {
        cancel();
        return NextResponse.json({ error: "Precheck request is too large." }, { status: 413 });
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    signal.throwIfAborted();
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
  } catch {
    return NextResponse.json({ error: "Invalid precheck JSON." }, { status: signal.aborted ? 408 : 400 });
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }

  const parsed = PrecheckSchema.safeParse(input);
  if (!parsed.success) {
    return NextResponse.json({ error: "Provide a valid targetUrl and optional includeX402Quote flag." }, { status: 400 });
  }
  try {
    parseBaselineUrl(parsed.data.targetUrl);
  } catch {
    return NextResponse.json({ error: "Use a public HTTP or HTTPS URL on the default port." }, { status: 400 });
  }

  const key = parsed.data.targetUrl;
  let baselineProbe = baselinesInFlight.get(key);
  if (!baselineProbe) {
    baselineProbe = runDatacenterBaselineProbe(parsed.data.targetUrl)
      .finally(() => baselinesInFlight.delete(key));
    baselinesInFlight.set(key, baselineProbe);
  }
  const [baseline, x402Quote] = await Promise.all([
    baselineProbe,
    parsed.data.includeX402Quote ? readChainstackX402Quote() : null,
  ]);
  return NextResponse.json({ baseline, x402Quote });
}
