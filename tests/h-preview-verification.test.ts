import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyPreviewVideo } from "../src/app/app/_client/tester/flow/preview-verification";

const file = () => new File([new Uint8Array([1, 2, 3, 4])], "proof.mp4", { type: "video/mp4" });
const input = {
  durationSec: 8,
  missionNonce: "CQ-TEST-2345",
  missionExpiresAt: Date.now() + 60_000,
  expectedCountryCode: "BR",
  checklistPrompt: "Open the page\nPay with Pix",
  testerWallet: "0x2222222222222222222222222222222222222222",
};

test("preview verification builds a passing local verdict without a server response", async () => {
  const result = await verifyPreviewVideo({ file: file(), ...input });
  assert.equal(result.verdict.decision, "APPROVED");
  assert.equal(result.videoSizeBytes, 4);
  assert.match(result.videoSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.fxPreview, null);
  assert.equal(result.ripioUrl, null);
  assert.ok(result.verdict.checks.every((check) => check.passed));
  assert.deepEqual(result.verdict.stepResults?.map((step) => step.passed), [true, true]);
});

test("preview verification rejects invalid local metadata", async () => {
  const result = await verifyPreviewVideo({ file: file(), ...input, durationSec: 61 });
  assert.equal(result.verdict.decision, "REJECTED_FRAUD");
  assert.equal(result.verdict.checks.find((check) => check.id === "video_duration")?.passed, false);
});
