import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { POST } from "../src/app/api/tester/verify/route";
import type { VerificationVerdict } from "../src/lib/fraud-verifier";

const video = new Uint8Array(readFileSync(new URL("../public/preview/feira-boa-checkout.mp4", import.meta.url)));
const mission = {
  missionNonce: "CQ-TEST-2345",
  expectedCountryCode: "BR",
  targetUrl: "https://example.com/",
  checklistPrompt: "Verify the checkout",
  corridor: "wBRL",
  rewardUsdt: "1.25",
  testerWallet: "0x1111111111111111111111111111111111111111",
  testerNotes: "Checked the checkout flow and confirmed the Pix price.",
  videoDurationSec: "11.04",
};
const claim = {
  claimId: "convex-claim-one",
  missionNonce: mission.missionNonce,
  missionExpiresAt: Date.now() + 60_000,
  completionExpiresAt: Date.now() + 360_000,
  expectedCountryCode: mission.expectedCountryCode,
  targetUrl: mission.targetUrl,
  checklistPrompt: mission.checklistPrompt,
  corridor: mission.corridor,
  rewardUsdt: Number(mission.rewardUsdt),
  attempt: 1,
};
const secret = "local-test-verification-secret";

function videoRequest() {
  const form = new FormData();
  for (const [key, value] of Object.entries(mission)) form.set(key, value);
  form.set("video", new Blob([video], { type: "video/mp4" }), "proof.mp4");
  return new Request("http://localhost/api/tester/verify", {
    method: "POST", body: form, headers: { authorization: "Bearer firebase-token" },
  });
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

test("a replayed video is rejected before the paid model call", async (t) => {
  setEnv(t, {
    TESTER_VERIFICATION_SECRET: secret,
    NEXT_PUBLIC_CONVEX_URL: "https://test.convex.cloud",
    GEMINI_API_KEY: "test-gemini-key",
  });
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === "https://test.convex.cloud/api/query") {
      return Response.json({ status: "success", value: true });
    }
    if (url === "https://test.convex.cloud/api/mutation") {
      return Response.json({ status: "success", value: claim });
    }
    if (url === "https://api.textilecredit.com/v2/rfq/preview") {
      return Response.json({ data: { status: "no_quote" } });
    }
    assert.fail(`Unexpected network request: ${url}`);
  });

  const response = await POST(videoRequest());
  assert.equal(response.status, 200);
  const result: { verdict: VerificationVerdict } = await response.json();
  // Vision handles fetch failures internally, so assert its requests never reached the stub.
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(result.verdict.decision, "REJECTED_FRAUD");
  assert.equal(result.verdict.extractedObservations, null);
  assert.deepEqual(result.verdict.checks.filter((check) => check.severity === "hard" && !check.passed).map((check) => check.id),
    ["duplicate_hash"]);
});
