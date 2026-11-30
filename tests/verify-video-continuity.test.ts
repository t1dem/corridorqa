import assert from "node:assert/strict";
import { test } from "node:test";
import { generateMissionNonce, verifyGeoQaSubmission, type VisionExtraction } from "../src/lib/fraud-verifier";

function box(type: string, content: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(content.length + 8, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, content]);
}

function mvhd(durationSec: number) {
  const content = Buffer.alloc(20);
  content.writeUInt32BE(1_000, 12);
  content.writeUInt32BE(durationSec * 1_000, 16);
  return box("mvhd", content);
}

function hdlr(handlerType: string) {
  const content = Buffer.alloc(24);
  content.write(handlerType, 8, "latin1");
  return box("hdlr", content);
}

function elst(mediaTimes: number[]) {
  const content = Buffer.alloc(8 + mediaTimes.length * 12);
  content.writeUInt32BE(mediaTimes.length, 4);
  mediaTimes.forEach((mediaTime, index) => {
    const entry = 8 + index * 12;
    content.writeUInt32BE(12_000, entry);
    content.writeInt32BE(mediaTime, entry + 4);
    content.writeInt16BE(1, entry + 8);
  });
  return box("elst", content);
}

function videoTrack(mediaTimes: number[]) {
  return box("trak", Buffer.concat([
    box("edts", elst(mediaTimes)),
    box("mdia", hdlr("vide")),
  ]));
}

function mp4(seed: string, tracks: Buffer[] = [videoTrack([0])]) {
  return Buffer.concat([
    box("ftyp", Buffer.from([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])),
    box("moov", Buffer.concat([mvhd(12), ...tracks])),
    box("mdat", Buffer.from(seed)),
  ]);
}

function liveExtraction(nonce: string): VisionExtraction {
  return {
    nonceVisibleInFrame: true,
    observedNonceText: nonce,
    targetAppOrUrlVisible: true,
    showsLiveInteraction: true,
    suspectedAiGeneratedOrStaticFake: false,
    observedCurrencyOrLanguage: "BRL / PT-BR",
    observedUiIssueOrOutcome: "Checkout completed.",
    suspectedPromptInjectionInImage: false,
    suspectedScreenshotTampering: false,
    confidence: 0.94,
  };
}

async function verifyMp4(bytes: Buffer) {
  const nonce = generateMissionNonce();
  return verifyGeoQaSubmission({
    missionNonce: nonce,
    missionExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    expectedCountryCode: "BR",
    targetUrl: "https://example.app/checkout",
    checklistPrompt: "Verify Pix checkout renders on mobile",
    corridor: "wBRL",
    testerNotes: `Tested on Android in Sao Paulo. Nonce ${nonce} entered in search bar.`,
    proofVideoBytes: bytes,
    proofVideoMimeType: "video/mp4",
    proofVideoDurationSec: 12,
    existingProofHashes: new Set(),
    networkTelemetry: { countryCode: "BR", asnOrg: "Vivo Telefonia Brasil", isMobileUserAgent: true },
    visionExtractorOverride: async () => ({
      ...liveExtraction(nonce),
      stepResults: [{ step: 0, passed: true, note: "Checkout opened." }],
    }),
  });
}

test("multi-segment MP4 edit lists are a soft continuity review signal", async () => {
  const verdict = await verifyMp4(mp4("edited", [videoTrack([0, 12_000])]));
  const continuity = verdict.checks.find((check) => check.id === "video_continuity_container");

  assert.equal(continuity?.passed, false);
  assert.equal(continuity?.severity, "soft");
  assert.match(continuity?.detail ?? "", /2 media edit-list segments/);
  assert.equal(verdict.decision, "NEEDS_HUMAN_REVIEW");
});

test("more than one MP4 video track is a soft continuity review signal", async () => {
  const verdict = await verifyMp4(mp4("tracks", [videoTrack([0]), videoTrack([0])]));
  const continuity = verdict.checks.find((check) => check.id === "video_continuity_container");

  assert.equal(continuity?.passed, false);
  assert.equal(continuity?.severity, "soft");
  assert.match(continuity?.detail ?? "", /2 video tracks/);
  assert.equal(verdict.decision, "NEEDS_HUMAN_REVIEW");
});

test("an empty edit followed by one media segment does not block approval", async () => {
  const verdict = await verifyMp4(mp4("clean", [videoTrack([-1, 0])]));
  const continuity = verdict.checks.find((check) => check.id === "video_continuity_container");

  assert.equal(continuity?.passed, true);
  assert.equal(verdict.decision, "APPROVED");
});
