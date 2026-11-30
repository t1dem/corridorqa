import { useMemo } from "react";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import type { VerificationVerdict } from "@/lib/fraud-verifier";
import type { RecipientHygieneReport } from "@/lib/sybil-check";
import type { TextilePreviewQuote } from "@/lib/textile-fx";
import type { SubmitResult } from "../../data/tester-backend";

export const SAMPLE_VIDEO = "/preview/feira-boa-checkout.mp4";
/** Preview keeps small videos as data URLs so the client side can still play them after a reload. */
export const PREVIEW_INLINE_BYTES = 2 * 1024 * 1024;

export type TaskAccess = { kind: "task" } | { kind: "link"; linkSecret: string };

export type HeldClaim = {
  _id: Id<"claims">;
  nonce: string;
  expiresAt: number;
  status: "held";
  submissionGraceExpiresAt?: number;
};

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


export interface PickedVideo { file: File; url: string; duration: number; sample: boolean }

/**
 * Clock skew between this phone and the server, derived once per query result: serverNow rides along
 * with the task query, so the offset is recomputed only when a fresh serverNow arrives, not on every render.
 * Convex may serve a cached result whose serverNow is minutes old, which would look like the server
 * running behind and stretch every countdown. Only a server ahead of the phone is trusted, so the
 * timer can run short but never promises time the server will not give.
 */
export function useServerOffset(serverNow: number) {
  return useMemo(() => Math.max(serverNow - Date.now(), 0), [serverNow]);
}

/** The task's checklist as separate lines; clients write one step per line. */
export function stepsOf(task: { checklistPrompt: string }) {
  return task.checklistPrompt.split("\n").map((line) => line.trim()).filter(Boolean);
}
