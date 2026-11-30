import { ConvexError } from "convex/values";
import type { Doc } from "../../../../../convex/_generated/dataModel";
import { CORRIDOR_TOKENS, type CorridorSymbol } from "@/lib/celo-config";
import { MARKETS, type Market } from "@/components/model";

export type TaskStatus = Doc<"tasks">["status"];
export type VerdictStatus = Doc<"submissions">["verdictStatus"];
export type Tone = "neutral" | "progress" | "attention" | "ok" | "bad" | "muted";

export const CORRIDORS = Object.keys(CORRIDOR_TOKENS) as CorridorSymbol[];

export function marketFor(corridor: CorridorSymbol): Market {
  return MARKETS[corridor];
}

export function usd(amount: number) {
  return `$${amount.toFixed(2)}`;
}

export function localAmount(corridor: CorridorSymbol, amount: number) {
  const digits = amount >= 1000 ? 0 : 2;
  const value = amount.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${value} ${corridor}`;
}

export const TASK_STATUS: Record<TaskStatus, { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "neutral" },
  claimed: { label: "Tester on it", tone: "progress" },
  in_review: { label: "In review", tone: "attention" },
  paid: { label: "Paid", tone: "ok" },
  cancelled: { label: "Cancelled", tone: "muted" },
  expired: { label: "Expired", tone: "muted" },
};

export const VERDICT_TONE: Record<VerdictStatus, Tone> = {
  pending: "progress",
  approved: "ok",
  needs_review: "attention",
  rejected_fraud: "bad",
  rejected_injection: "bad",
};

export function verdictLabel(status: VerdictStatus, checks: { passed: boolean }[]) {
  const failed = checks.filter((check) => !check.passed).length;
  switch (status) {
    case "pending": return "The agent is checking the video";
    case "approved": return `Passed all ${checks.length} checks`;
    case "needs_review": return `${failed} of ${checks.length} checks need a look`;
    case "rejected_fraud": return "Blocked: looks fake";
    case "rejected_injection": return "Blocked: hidden instructions to the agent";
  }
}

/** Plain-language names for the verifier's check ids; unknown ids fall back to the stored label. */
const CHECK_COPY: Record<string, string> = {
  nonce_ttl: "Submitted within the 20-minute hold",
  video_required: "Screen recording attached",
  video_duration: "Video length looks normal",
  duplicate_hash: "Video not reused from another task",
  asn_datacenter: "No known VPN or datacenter detected",
  network_unverified: "Network and country detected",
  geo_consistency: "Recorded in the target country",
  prompt_injection_text: "No hidden instructions in the tester's note",
  vision_unavailable: "Agent watched the video",
  vision_injection: "No hidden instructions inside the video",
  transcript_unavailable: "Agent read the text on screen",
  live_video_authenticity: "Real screen interaction, not a still or AI image",
  nonce_in_frame: "One-time code visible in the video",
  tampering_check: "No signs of editing",
};

export function checkLabel(check: { id: string; label: string }) {
  return CHECK_COPY[check.id] ?? check.label;
}

export function errorMessage(error: unknown) {
  if (error instanceof ConvexError) return typeof error.data === "string" ? error.data : "Request failed.";
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

export function hostOf(url: string) {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");
    return `${parsed.hostname.replace(/^www\./, "")}${path}`;
  } catch {
    return url;
  }
}

export function shortAddress(address: string) {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export function relativeTime(timestamp: number, now: number) {
  const minutes = Math.round((now - timestamp) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export function timeLeft(until: number, now: number) {
  const ms = Math.max(0, until - now);
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes >= 60) {
    const hours = Math.floor(totalMinutes / 60);
    return `${hours} h ${totalMinutes % 60} min`;
  }
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${totalMinutes}:${String(seconds).padStart(2, "0")}`;
}

export function shortDate(timestamp: number) {
  return new Date(timestamp).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
