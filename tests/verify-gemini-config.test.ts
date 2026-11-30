import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { verifyGeoQaSubmission } from "../src/lib/fraud-verifier";

const nonce = "CQ-TEST-2345";

function box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length);
  header.write(type, 4, "ascii");
  return Buffer.concat([header, payload]);
}

function videoBytes(seed: string, durationSec = 10): Buffer {
  const mvhd = Buffer.alloc(20);
  mvhd.writeUInt32BE(1_000, 12);
  mvhd.writeUInt32BE(Math.round(durationSec * 1_000), 16);
  return Buffer.concat([
    box("ftyp", Buffer.from([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])),
    box("moov", box("mvhd", mvhd)),
    box("mdat", Buffer.from(seed)),
  ]);
}

function setEnv(t: TestContext, env: Record<string, string | undefined>) {
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function verificationInput() {
  return {
    missionNonce: nonce,
    missionExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    expectedCountryCode: "BR",
    targetUrl: "https://example.com/",
    checklistPrompt: "Verify the checkout",
    corridor: "wBRL" as const,
    testerNotes: "Checked the checkout.",
    proofVideoBytes: videoBytes("gemini-config"),
    proofVideoMimeType: "video/mp4",
    proofVideoDurationSec: 10,
    existingProofHashes: new Set<string>(),
    networkTelemetry: { countryCode: "BR", asnOrg: "Vivo Brasil" },
  };
}

function extractionText() {
  return JSON.stringify({
    nonceVisibleInFrame: true,
    observedNonceText: nonce,
    targetAppOrUrlVisible: true,
    showsLiveInteraction: true,
    suspectedAiGeneratedOrStaticFake: false,
    observedCurrencyOrLanguage: "BRL",
    observedUiIssueOrOutcome: "The checkout loaded.",
    suspectedPromptInjectionInImage: false,
    suspectedScreenshotTampering: false,
    confidence: 0.99,
    stepResults: [{ step: 0, passed: true, atSec: 2, note: "Checkout opened." }],
  });
}

function geminiResponse(text: string, finishReason: string, continuationToken?: string) {
  return Response.json({
    candidates: [{
      content: { role: "model", parts: [{ text }] },
      finishReason,
      ...(continuationToken ? { continuationToken } : {}),
    }],
  });
}

test("Gemini continuation tokens do not multiply verification requests beyond the two passes", async (t) => {
  setEnv(t, { GEMINI_API_KEY: "test-gemini-key" });
  let continuationCalls = 0;
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    geminiResponse(continuationCalls++ === 0 ? extractionText() : "Checkout text", "CONTINUATION", "continuation-token"),
  );

  const verdict = await verifyGeoQaSubmission(verificationInput());

  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(verdict.decision, "NEEDS_HUMAN_REVIEW");
});

test("retryable Gemini failures are not retried inside one verification", async (t) => {
  setEnv(t, { GEMINI_API_KEY: "test-gemini-key" });
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: { code: 500, message: "backend error", status: "INTERNAL" } }, { status: 500 }),
  );

  const verdict = await verifyGeoQaSubmission(verificationInput());

  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(verdict.decision, "NEEDS_HUMAN_REVIEW");
});
