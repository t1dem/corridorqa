import { CORRIDOR_TOKENS, type CorridorSymbol } from "@/lib/celo-config";
import { MARKETS, type Market } from "@/components/model";

export type Tone = "neutral" | "progress" | "attention" | "ok" | "bad" | "muted";

export const CORRIDORS = Object.keys(CORRIDOR_TOKENS) as CorridorSymbol[];

export function marketFor(corridor: CorridorSymbol): Market {
  return MARKETS[corridor];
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

function isConvexError(error: unknown): error is Error & { data: unknown } {
  return error instanceof Error && error.name === "ConvexError" && "data" in error;
}

export function errorMessage(error: unknown) {
  if (isConvexError(error)) return typeof error.data === "string" ? error.data : "Request failed.";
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
