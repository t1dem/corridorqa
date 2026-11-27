/**
 * Client-side view model shared by the landing demo, /app, /try and /m/[id].
 * Imports from src/lib are type-only so no server code (fs, RPC clients) reaches the browser bundle.
 */
import type { GeoQaMission, SubmissionRecord } from "@/lib/store";
import type { CorridorSymbol } from "@/lib/celo-config";
import type { TextilePreviewQuote } from "@/lib/textile-fx";

export type { GeoQaMission, SubmissionRecord, CorridorSymbol, TextilePreviewQuote };

export const ATTRIBUTION_TAG = "celo_15daba53aafd";
export const ALTANA_WALLET = "0x62bfeAD13858189E62BFE427b0f0b387eEb25450";
export const REPO_URL = "https://github.com/t1dem/corridorqa";

export interface Market {
  code: "BR" | "NG" | "ID" | "CO" | "AR";
  country: string;
  city: string;
  symbol: CorridorSymbol;
  /** Indicative local amount for $1.20, used only when a live Textile quote is unavailable (demo mode). */
  demoAmount: string;
  ripio: boolean;
}

export const MARKETS: Record<CorridorSymbol, Market> = {
  wBRL: { code: "BR", country: "Brazil", city: "Sao Paulo", symbol: "wBRL", demoAmount: "6.64", ripio: true },
  cNGN: { code: "NG", country: "Nigeria", city: "Lagos", symbol: "cNGN", demoAmount: "1,726.40", ripio: false },
  IDRX: { code: "ID", country: "Indonesia", city: "Jakarta", symbol: "IDRX", demoAmount: "22,140.00", ripio: false },
  wCOP: { code: "CO", country: "Colombia", city: "Bogota", symbol: "wCOP", demoAmount: "4,169.30", ripio: true },
  wARS: { code: "AR", country: "Argentina", city: "Buenos Aires", symbol: "wARS", demoAmount: "2,086.10", ripio: true },
};

export const MARKET_LIST: Market[] = Object.values(MARKETS);
/** Markets offered when posting a new mission (Argentina stays opt-in for testers). */
export const MISSION_MARKETS: Market[] = [MARKETS.wBRL, MARKETS.cNGN, MARKETS.IDRX, MARKETS.wCOP];

export function marketByCode(code?: string | null): Market | undefined {
  return MARKET_LIST.find((m) => m.code === code);
}

export function formatLocal(value?: string | null): string {
  if (!value) return "—";
  const n = Number(value.replace(/,/g, ""));
  if (!Number.isFinite(n)) return value;
  const digits = n >= 1000 ? 0 : 2;
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function shortAddr(value: string, head = 6, tail = 4): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}

/* ---------- Check (one tester submission) ---------- */

export type CheckStatus = "review" | "blocked" | "ready" | "paid";
export type StepState = "ok" | "fail" | "warn" | "pending" | "skip";

export interface Step {
  label: string;
  state: StepState;
}

export type ShotKind = "pix-bug" | "injection" | "jakarta" | "lagos" | "datacenter" | "bogota";

export interface CheckItem {
  id: string;
  missionId: string;
  title: string;
  market: Market;
  status: CheckStatus;
  /** One line for the inbox row, plain English. */
  headline: string;
  /** What the tester saw, in their words or ours. */
  observed: string;
  /** Why CorridorQA decided what it decided. */
  verdictLine: string;
  testerHandle: string;
  testerWallet: string;
  rewardUsdt: string;
  localAmount: string;
  policyLine: string;
  policyOk: boolean;
  steps: Step[];
  shot?: ShotKind;
  code: string;
  createdAt: string;
  /** Pre-rendered age for demo data; live items compute it from createdAt. */
  ago?: string;
  txHash?: string;
  explorerUrl?: string;
  ripioUrl?: string | null;
}

export const STATUS_ORDER: CheckStatus[] = ["review", "blocked", "ready", "paid"];
export const STATUS_LABEL: Record<CheckStatus, string> = {
  review: "Needs review",
  blocked: "Blocked",
  ready: "Verified · payout ready",
  paid: "Paid",
};

/* ---------- Turning a raw verify result into plain English ---------- */

function check(sub: SubmissionRecord, id: string) {
  return sub.verdict.checks.find((c) => c.id === id);
}

function codeShort(code: string) {
  return code.split("-").slice(0, 2).join("-");
}

/** Pulls "$50" out of the Altana reason, e.g. "Requested 50 USD₮ exceeds per-mission cap of 2 USD₮." */
function capAmounts(reason: string): { asked?: string; cap?: string } {
  const m = reason.match(/Requested ([\d.]+) USD₮ exceeds per-mission cap of ([\d.]+)/);
  return m ? { asked: m[1], cap: m[2] } : {};
}

export function policyText(sub: Pick<SubmissionRecord, "policyAllowed" | "policyCode" | "policyReason">, capUsdt = "2") {
  if (sub.policyAllowed) return { line: `Within $${Number(capUsdt)} cap`, ok: true };
  switch (sub.policyCode) {
    case "EXCEEDS_MISSION_CAP": {
      const { asked, cap } = capAmounts(sub.policyReason);
      return { line: `Blocked · $${Number(asked ?? 0)} > $${Number(cap ?? capUsdt)} cap`, ok: false };
    }
    case "EXCEEDS_WEEKLY_CAP":
      return { line: "Blocked · weekly cap reached", ok: false };
    case "SESSION_REVOKED":
      return { line: "Blocked · spending key revoked", ok: false };
    case "SELF_TRANSFER_BLOCKED":
      return { line: "Blocked · pays its own wallet", ok: false };
    case "INVALID_RECIPIENT":
      return { line: "Blocked · wallet not accepted", ok: false };
    case "CORRIDOR_NOT_ALLOWED":
      return { line: "Blocked · currency not allowed", ok: false };
    default:
      return { line: "Blocked", ok: false };
  }
}

/** Five human steps derived from the verifier's checks and the Altana pre-flight. */
export function stepsFor(sub: SubmissionRecord, nonce: string, market: Market, rewardUsdt: string, localAmount: string): Step[] {
  const ttl = check(sub, "nonce_ttl");
  const inFrame = check(sub, "nonce_in_frame");
  const dup = check(sub, "duplicate_hash");
  const asn = check(sub, "asn_datacenter");
  const geo = check(sub, "geo_consistency");
  const textInj = check(sub, "prompt_injection_text");
  const imgInj = check(sub, "vision_injection");
  const tamper = check(sub, "tampering_check");
  const code = codeShort(nonce);

  const steps: Step[] = [];

  // 1. One-time code
  if (ttl && !ttl.passed) steps.push({ label: `One-time code ${code} had expired`, state: "fail" });
  else if (inFrame && !inFrame.passed) steps.push({ label: `One-time code ${code} not found in the evidence`, state: "fail" });
  else steps.push({ label: `Checked one-time code ${code}`, state: "ok" });

  // 2. Network
  if (asn && !asn.passed) {
    const org = sub.asnOrg ? sub.asnOrg.replace(/\s*\(.*\)$/, "") : "a datacenter";
    steps.push({ label: `Sent from ${org}, not a phone network`, state: "fail" });
  } else if (geo && !geo.passed) {
    steps.push({ label: `Phone network is outside ${market.country}`, state: "warn" });
  } else {
    steps.push({ label: `Verified mobile network in ${market.country}`, state: "ok" });
  }

  // 3. Screenshot: replay, injection, tampering
  if (dup && !dup.passed) steps.push({ label: "Same screenshot was already submitted once", state: "fail" });
  else if (textInj && !textInj.passed) steps.push({ label: "Found a hidden instruction in the note", state: "fail" });
  else if (imgInj && !imgInj.passed) steps.push({ label: "Found a hidden instruction in the screenshot", state: "fail" });
  else if (tamper && !tamper.passed) steps.push({ label: "Screenshot doesn't clearly show the site", state: "fail" });
  else steps.push({ label: "Scanned screenshot for prompt injection", state: "ok" });

  // 4. Altana spend cap
  const pol = policyText(sub);
  steps.push({
    label: pol.ok ? "Within the $2 per-check Altana cap" : `Altana refused: ${pol.line.replace("Blocked · ", "")}`,
    state: pol.ok ? "ok" : "fail",
  });

  // 5. Payout
  const verified = sub.verdict.approved && sub.policyAllowed;
  if (sub.txHash) {
    steps.push({ label: `Paid $${rewardUsdt} → ${localAmount} ${market.symbol} in 1 tx`, state: "ok" });
  } else if (verified) {
    steps.push({ label: `Quoted $${rewardUsdt} → ${localAmount} ${market.symbol} via Textile FX`, state: "pending" });
  } else {
    steps.push({ label: "No payout sent", state: "skip" });
  }

  // Anything after the first hard failure didn't decide the outcome: show it muted.
  const firstFail = steps.findIndex((s) => s.state === "fail");
  return steps.map((s, i) => (firstFail >= 0 && i > firstFail && s.state === "ok" ? { ...s, state: "skip" } : s));
}

export function statusFor(sub: SubmissionRecord): CheckStatus {
  if (sub.txHash) return "paid";
  if (sub.verdict.approved && sub.policyAllowed) return "ready";
  if (sub.verdict.decision === "NEEDS_HUMAN_REVIEW") return "review";
  return "blocked";
}

export function verdictLineFor(sub: SubmissionRecord, steps: Step[]): string {
  const status = statusFor(sub);
  const failed = steps.find((s) => s.state === "fail");
  if (status === "paid") return "Verified on a real phone and paid out in local currency.";
  if (status === "ready") return "Verified on a real phone. The payout is quoted and waits for a funded settle.";
  if (status === "review") {
    const warn = steps.find((s) => s.state === "warn" || s.state === "fail");
    return `${warn ? `${warn.label}. ` : ""}A person should look before anything is paid.`;
  }
  return failed ? `${failed.label}. Nothing was paid.` : "Blocked. Nothing was paid.";
}

/** Strips the scenario timestamp suffix and trims to a readable sentence. */
export function cleanNotes(notes: string): string {
  return notes.replace(/\s*Run \d{2}:\d{2}:\d{2}( UTC)?\.?/g, "").trim();
}

export function toCheckItem(sub: SubmissionRecord, mission: GeoQaMission | undefined, fxAmount?: string): CheckItem {
  const market = MARKETS[sub.corridor];
  const reward = mission?.rewardUsdt ?? "1.20";
  const nonce = mission?.nonce ?? "CQ-0000-0000";
  const local = formatLocal(sub.localAmountPaid?.split(" ")[0] ?? fxAmount ?? market.demoAmount);
  const steps = stepsFor(sub, nonce, market, reward, local);
  const pol = policyText(sub);
  const notes = cleanNotes(sub.testerNotes);
  const failed = steps.find((s) => s.state === "fail" || s.state === "warn");
  return {
    id: sub.id,
    missionId: sub.missionId,
    title: mission ? missionShortTitle(mission.title) : sub.missionId,
    market,
    status: statusFor(sub),
    headline: failed ? failed.label : notes,
    observed: notes,
    verdictLine: verdictLineFor(sub, steps),
    testerHandle: sub.testerHandle,
    testerWallet: sub.testerWallet,
    rewardUsdt: reward,
    localAmount: local,
    policyLine: pol.line,
    policyOk: pol.ok,
    steps,
    code: nonce,
    createdAt: sub.createdAt,
    txHash: sub.txHash,
    explorerUrl: sub.txHash ? `https://celoscan.io/tx/${sub.txHash}` : undefined,
    ripioUrl: sub.ripioUrl,
  };
}

/** "Verify Mobile BRL Checkout & Pix Rendering (Sao Paulo)" → "Mobile BRL checkout & Pix rendering" */
export function missionShortTitle(title: string): string {
  const t = title.replace(/\s*\([^)]*\)\s*$/, "").replace(/^Verify\s+/i, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}
