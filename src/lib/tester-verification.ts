import type { FraudCheckItem, VerificationVerdict } from "./fraud-verifier";
import type { RecordingFacts, StepResult } from "./recording-evidence";
import type { TextilePreviewQuote } from "./textile-fx";

export const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
export const MAX_VIDEO_BYTES = 25 * 1024 * 1024;
export const MIN_VIDEO_DURATION_SEC = 3;
export const MAX_VIDEO_DURATION_SEC = 60;
export const TESTER_VERIFICATION_HEADER = "X-Tester-Verification";

const VERDICT_STATUS = {
  APPROVED: "approved",
  NEEDS_HUMAN_REVIEW: "needs_review",
  REJECTED_FRAUD: "rejected_fraud",
  REJECTED_INJECTION: "rejected_injection",
} as const;

type VerdictStatus = (typeof VERDICT_STATUS)[keyof typeof VERDICT_STATUS];

export function getVerifiedSubmissionFields(
  verdict: VerificationVerdict,
  fxPreview: TextilePreviewQuote | null,
  ripioUrl: string | null,
) {
  return {
    verdictStatus: VERDICT_STATUS[verdict.decision],
    verdictChecks: verdict.checks,
    stepResults: verdict.stepResults,
    recordingFacts: verdict.recordingFacts,
    aiSummary: verdict.extractedObservations?.observedUiIssueOrOutcome,
    localAmount: fxPreview?.buyAmountHuman ? Number(fxPreview.buyAmountHuman) : undefined,
    fxRate: fxPreview?.effectiveRate ? Number(fxPreview.effectiveRate) : undefined,
    ripioUrl: ripioUrl ?? undefined,
  };
}

type Verification = {
  claimId: string;
  missionNonce: string;
  missionExpiresAt: number;
  expectedCountryCode: string;
  targetUrl: string;
  checklistPrompt: string;
  corridor: string;
  rewardUsdt: number;
  testerWallet: string;
  testerNotes: string;
  videoSha256: string;
  videoSizeBytes: number;
  videoMimeType: string;
  videoDurationSec?: number;
  countryCode?: string;
  asnOrg?: string;
  verdictStatus: VerdictStatus;
  verdictChecks: FraudCheckItem[];
  stepResults?: StepResult[];
  recordingFacts?: RecordingFacts;
  aiSummary?: string;
  localAmount?: number;
  fxRate?: number;
  ripioUrl?: string | null;
};

function verificationData(evidence: Verification) {
  const { stepResults, recordingFacts } = evidence;
  const extended = stepResults !== undefined || recordingFacts !== undefined;
  return new TextEncoder().encode(JSON.stringify([
    extended ? "corridorqa-tester-v3" : "corridorqa-tester-v2",
    evidence.claimId,
    evidence.missionNonce,
    evidence.missionExpiresAt,
    evidence.expectedCountryCode,
    evidence.targetUrl,
    evidence.checklistPrompt,
    evidence.corridor,
    evidence.rewardUsdt,
    evidence.testerWallet.toLowerCase(),
    evidence.testerNotes,
    evidence.videoSha256,
    evidence.videoSizeBytes,
    evidence.videoMimeType,
    evidence.videoDurationSec,
    evidence.countryCode,
    evidence.asnOrg,
    evidence.verdictStatus,
    evidence.verdictChecks.map(({ id, label, passed, severity, detail }) => [id, label, passed, severity, detail]),
    evidence.aiSummary,
    evidence.localAmount,
    evidence.fxRate,
    evidence.ripioUrl,
    ...(extended ? [
      stepResults?.map(({ step, passed, atSec, note }) => [step, passed, atSec === undefined ? null : String(atSec), note]),
      recordingFacts && [recordingFacts.city, recordingFacts.device, recordingFacts.timeZone],
    ] : []),
  ]));
}

function importSigningKey(secret: string, usage: KeyUsage) {
  return crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage],
  );
}

export async function signTesterVerification(secret: string, evidence: Verification) {
  const key = await importSigningKey(secret, "sign");
  const signature = await crypto.subtle.sign("HMAC", key, verificationData(evidence));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function verifyTesterVerification(secret: string, evidence: Verification, token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  const signature = Uint8Array.from(token.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  const key = await importSigningKey(secret, "verify");
  return crypto.subtle.verify("HMAC", key, signature, verificationData(evidence));
}
