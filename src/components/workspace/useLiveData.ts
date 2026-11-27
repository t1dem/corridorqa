"use client";

import { useCallback, useEffect, useState } from "react";
import type { MainnetSettlementProof } from "@/lib/mainnet-ledger";
import type { X402QuoteSummary } from "@/lib/x402-client";
import {
  ALTANA_WALLET,
  ATTRIBUTION_TAG,
  MARKETS,
  MARKET_LIST,
  formatLocal,
  missionShortTitle,
  toCheckItem,
  type CheckItem,
  type GeoQaMission,
  type SubmissionRecord,
  type TextilePreviewQuote,
} from "../model";
import type { CorridorView, MissionView, RailsView, WorkspaceData } from "./types";

/* Response shapes of src/app/api/** (kept in sync by hand; see route files). */
interface MissionsResponse {
  policy: { maxPerMissionUsdt: string; weeklyCapUsdt: string; spentThisWeekUsdt: string; revoked: boolean };
  missions: GeoQaMission[];
  submissions: SubmissionRecord[];
}
interface TreasuryResponse {
  activeAttributionTag?: string;
  policy?: MissionsResponse["policy"];
  onchain?: { walletAddress: string; celoBalance: string; usdtBalance: string };
  error?: string;
}
interface CorridorsResponse {
  corridors?: TextilePreviewQuote[];
  error?: string;
}
interface LedgerResponse {
  ledger?: { settlements: MainnetSettlementProof[] };
  x402Probe?: X402QuoteSummary | null;
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function expiresIn(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "expired";
  const h = Math.round(ms / 3_600_000);
  return h >= 36 ? `in ${Math.round(h / 24)} d` : `in ${Math.max(1, h)} h`;
}

function settlementToCheck(s: MainnetSettlementProof): CheckItem {
  const market = MARKETS[s.corridor];
  const local = formatLocal(s.localAmountPaid.split(" ")[0]);
  return {
    id: s.id,
    missionId: s.missionId,
    title: missionShortTitle(s.missionTitle),
    market,
    status: "paid",
    headline: `Paid ${local} ${market.symbol} on Celo Mainnet`,
    observed: s.missionTitle,
    verdictLine: "Verified and settled on Celo Mainnet in one transaction.",
    testerHandle: s.testerHandle,
    testerWallet: s.recipientAddress,
    rewardUsdt: s.usdtSpent,
    localAmount: local,
    policyLine: "Within $2 cap",
    policyOk: true,
    steps: [
      { label: "Checked one-time code", state: "ok" },
      { label: `Verified mobile network in ${market.country}`, state: "ok" },
      { label: "Scanned screenshot for prompt injection", state: "ok" },
      { label: `Swapped $${s.usdtSpent} USD₮ → ${local} ${market.symbol} via Textile FX`, state: "ok" },
      { label: "Settled in 1 tx under the Altana cap", state: "ok" },
    ],
    code: "—",
    createdAt: s.settledAt,
    txHash: s.txHash,
    explorerUrl: `https://celoscan.io/tx/${s.txHash}`,
    ripioUrl: s.ripioUrl,
  };
}

const EMPTY_RAILS: RailsView = {
  walletAddress: ALTANA_WALLET,
  perMissionCap: "2.00",
  weeklyCap: "10.00",
  spentThisWeek: "0.00",
  revoked: false,
  liveCorridors: null,
  attribution: ATTRIBUTION_TAG,
};

export function useLiveData(enabled: boolean) {
  const [missionsRes, setMissionsRes] = useState<MissionsResponse | null>(null);
  const [treasury, setTreasury] = useState<TreasuryResponse | null>(null);
  const [quotes, setQuotes] = useState<TextilePreviewQuote[] | null>(null);
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | undefined>();

  const reloadMissions = useCallback(async () => {
    const m = await getJson<MissionsResponse>("/api/missions");
    if (m?.missions) setMissionsRes(m);
    else setError("Couldn't load missions.");
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reloadMissions();
    void getJson<TreasuryResponse>("/api/treasury").then(setTreasury);
    void getJson<CorridorsResponse>("/api/corridors?amount=1.20").then((r) => setQuotes(r?.corridors ?? []));
    void getJson<LedgerResponse>("/api/ledger").then((r) => setLedger(r ?? {}));
  }, [enabled, reloadMissions]);

  const rates: Record<string, string | undefined> = {};
  for (const q of quotes ?? []) if (q.status === "preview") rates[q.corridor] = q.buyAmountHuman;

  const missions = missionsRes?.missions ?? [];
  const subs = missionsRes?.submissions ?? [];
  const settlements = ledger?.ledger?.settlements ?? [];
  const settledTx = new Set(settlements.map((s) => s.txHash.toLowerCase()));

  const checks: CheckItem[] = [
    ...settlements.map(settlementToCheck),
    ...subs
      .filter((s) => !s.txHash || !settledTx.has(s.txHash.toLowerCase()))
      .map((s) => toCheckItem(s, missions.find((m) => m.id === s.missionId), rates[s.corridor])),
  ];

  const missionViews: MissionView[] = missions.map((m) => {
    const market = MARKETS[m.corridor];
    const base = rates[m.corridor];
    const local = base ? formatLocal(String((Number(base) * Number(m.rewardUsdt)) / 1.2)) : quotes ? "—" : "…";
    return {
      id: m.id,
      title: missionShortTitle(m.title),
      market,
      targetUrl: m.targetUrl,
      rewardUsdt: m.rewardUsdt,
      localAmount: local,
      code: m.nonce,
      checks: subs.filter((s) => s.missionId === m.id).length,
      expires: expiresIn(m.expiresAt),
    };
  });

  const policy = treasury?.policy ?? missionsRes?.policy;
  const x402 = ledger === null ? undefined : (ledger.x402Probe?.amountUsdtHuman ?? null);
  const rails: RailsView = {
    ...EMPTY_RAILS,
    walletAddress: treasury?.onchain?.walletAddress ?? ALTANA_WALLET,
    usdtBalance: treasury?.onchain?.usdtBalance ?? (treasury ? "—" : undefined),
    celoBalance: treasury?.onchain?.celoBalance ?? (treasury ? "—" : undefined),
    perMissionCap: policy?.maxPerMissionUsdt ?? EMPTY_RAILS.perMissionCap,
    weeklyCap: policy?.weeklyCapUsdt ?? EMPTY_RAILS.weeklyCap,
    spentThisWeek: policy?.spentThisWeekUsdt ?? EMPTY_RAILS.spentThisWeek,
    revoked: policy?.revoked ?? false,
    liveCorridors: quotes ? quotes.filter((q) => q.status === "preview").length : null,
    attribution: treasury?.activeAttributionTag ?? ATTRIBUTION_TAG,
    x402Price: x402,
  };

  const corridors: CorridorView[] = MARKET_LIST.map((market) => ({
    market,
    amount: rates[market.symbol],
    live: quotes ? Boolean(rates[market.symbol]) : null,
  }));

  const data: WorkspaceData = { checks, missions: missionViews, rails, corridors, loading, error };
  return { data, rates, reloadMissions };
}
