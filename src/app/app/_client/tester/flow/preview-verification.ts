import type { FraudCheckItem, VerificationVerdict } from "@/lib/fraud-verifier";
import { checklistSteps } from "@/lib/recording-evidence";
import { MAX_VIDEO_BYTES, MAX_VIDEO_DURATION_SEC, MIN_VIDEO_DURATION_SEC, VIDEO_MIME_TYPES } from "@/lib/tester-verification";
import type { VerifyResponse } from "./shared";

function shaHex(digest: ArrayBuffer) {
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function passed(id: string, label: string, detail: string): FraudCheckItem {
  return { id, label, passed: true, severity: "hard", detail };
}

/** Preview verification is a local demo verdict: the file is read for metadata and never leaves the browser. */
export async function verifyPreviewVideo(params: {
  file: File;
  durationSec: number;
  missionNonce: string;
  missionExpiresAt: number;
  expectedCountryCode: string;
  checklistPrompt: string;
  testerWallet: string;
}): Promise<VerifyResponse> {
  const { file, durationSec, missionNonce, missionExpiresAt, expectedCountryCode, checklistPrompt, testerWallet } = params;
  const videoSha256 = shaHex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  const expired = Date.now() >= missionExpiresAt;
  const videoOk = file.size > 0 && file.size <= MAX_VIDEO_BYTES && VIDEO_MIME_TYPES.has(file.type);
  const durationOk = Number.isFinite(durationSec) && durationSec >= MIN_VIDEO_DURATION_SEC && durationSec <= MAX_VIDEO_DURATION_SEC;
  const valid = !expired && videoOk && durationOk;

  const checks: FraudCheckItem[] = [
    {
      id: "nonce_ttl",
      label: "One-time mission nonce active (within TTL)",
      passed: !expired,
      severity: "hard",
      detail: expired ? `Nonce ${missionNonce} expired.` : `Nonce ${missionNonce} is active.`,
    },
    {
      id: "video_required",
      label: "Mandatory screen-recording video proof attached",
      passed: videoOk,
      severity: "hard",
      detail: videoOk ? `Video proof present (${file.type}, ${file.size} bytes).` : "Rejected: missing or unsupported video.",
    },
    {
      id: "video_duration",
      label: `Declared video duration within ${MIN_VIDEO_DURATION_SEC}-${MAX_VIDEO_DURATION_SEC}s`,
      passed: durationOk,
      severity: "hard",
      detail: durationOk ? `Declared duration ${durationSec}s is within bounds.` : "Declared duration is outside the allowed bounds.",
    },
    {
      id: "duplicate_hash",
      label: "Unique evidence artifact (SHA-256 replay protection)",
      passed: valid,
      severity: "hard",
      detail: valid ? `Unique video hash ${videoSha256.slice(0, 12)}.` : "No valid video bytes to hash.",
    },
  ];

  if (valid) {
    checks.push(
      passed("asn_datacenter", "Residential / mobile network check (anti-datacenter ASN)", "Preview uses a local sample network."),
      passed("network_unverified", "Network telemetry attested (ASN org + geo country present)", "Preview uses a local sample network."),
      passed("geo_consistency", `Geo-IP region matches target market (${expectedCountryCode})`, "Preview uses the task country."),
      passed("live_video_authenticity", "Footage shows real live screen interaction (not static/AI fake)", "Preview accepts the local recording."),
      passed("nonce_in_frame", `One-time nonce ${missionNonce} verified in evidence`, "Preview accepts the local recording."),
      passed("tampering_check", "No obvious editing/tampering indicators", "Preview accepts the local recording."),
    );
  }

  const steps = checklistSteps(checklistPrompt);
  const verdict: VerificationVerdict = {
    approved: valid,
    decision: valid ? "APPROVED" : "REJECTED_FRAUD",
    score: Math.round((checks.filter((check) => check.passed).length / checks.length) * 100),
    checks,
    extractedObservations: null,
    stepResults: steps.map((_, step) => ({ step, passed: valid, atSec: Math.min(durationSec, Math.max(1, Math.round(durationSec * (step + 1) / (steps.length + 1)))) })),
    recordingFacts: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    proofSha256: videoSha256,
    verifiedAt: new Date().toISOString(),
  };

  return {
    videoSha256,
    videoSizeBytes: file.size,
    videoMimeType: file.type,
    countryCode: null,
    asnOrg: null,
    verdict,
    hygiene: {
      valid: true,
      independent: false,
      walletAddress: testerWallet,
      celoTxCount: null,
      celoBalance: null,
      warnings: [],
    },
    fxPreview: null,
    ripioUrl: null,
  };
}
