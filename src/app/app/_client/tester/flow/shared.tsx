import type { Id } from "../../../../../../convex/_generated/dataModel";
import type { VerificationVerdict } from "@/lib/fraud-verifier";
import type { RecipientHygieneReport } from "@/lib/sybil-check";
import type { TextilePreviewQuote } from "@/lib/textile-fx";
import type { SubmitResult } from "../../data/tester-backend";

export const CLAIM_MS = 20 * 60 * 1000;
export const SAMPLE_VIDEO = "/preview/feira-boa-checkout.mp4";
/** Preview keeps small videos as data URLs so the client side can still play them after a reload. */
export const PREVIEW_INLINE_BYTES = 2 * 1024 * 1024;

export type TaskAccess = { kind: "task" } | { kind: "link"; linkSecret: string };

export type HeldClaim = { _id: Id<"claims">; nonce: string; expiresAt: number; status: "held" };

export interface VerifyResponse {
  videoSha256: string;
  videoSizeBytes: number;
  videoMimeType: string;
  countryCode: "BR" | "NG" | "ID" | "CO" | "AR" | null;
  asnOrg: string | null;
  verdict: VerificationVerdict;
  hygiene: RecipientHygieneReport;
  fxPreview: TextilePreviewQuote | null;
  ripioUrl: string | null;
}

export interface LastRun { verification: VerifyResponse; outcome: SubmitResult }


export function IconRecord() {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} aria-hidden>
      <rect x="6.5" y="2.75" width="11" height="18.5" rx="2.5" />
      <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
    </svg>
  );
}
