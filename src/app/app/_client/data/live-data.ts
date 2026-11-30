"use client";

import { useEffect, useState } from "react";
import { formatUnits } from "viem";
import { CORRIDOR_TOKENS, type CorridorSymbol } from "@/lib/celo-config";
import { MARKETS } from "@/components/model";
import { CORRIDORS } from "./format";

/** Local tokens per 1 USD₮. */
export type Rates = Record<CorridorSymbol, number>;
export interface RatesState { rates: Rates; live: boolean; loading: boolean }

const QUOTE_USDT = 1.2;

const fallbackRates = Object.fromEntries(
  CORRIDORS.map((corridor) => [corridor, Number(MARKETS[corridor].demoAmount.replace(/,/g, "")) / QUOTE_USDT]),
) as Rates;

interface CorridorsResponse {
  corridors?: { corridor: CorridorSymbol; status: "preview" | "no_quote"; buyAmountRaw?: string }[];
}

// Textile quotes are slow (seconds), so every screen shares one request per page load.
let ratesRequest: Promise<RatesState> | null = null;

function fetchRates() {
  ratesRequest ??= fetch(`/api/corridors?amount=${QUOTE_USDT.toFixed(2)}`)
    .then((response) => response.json() as Promise<CorridorsResponse>)
    .then(({ corridors = [] }) => {
      const rates = { ...fallbackRates };
      let live = false;
      for (const quote of corridors) {
        const amount = quote.buyAmountRaw
          ? Number(formatUnits(BigInt(quote.buyAmountRaw), CORRIDOR_TOKENS[quote.corridor].decimals))
          : 0;
        if (quote.status === "preview" && amount > 0) {
          rates[quote.corridor] = amount / QUOTE_USDT;
          live = true;
        }
      }
      return { rates, live, loading: false };
    })
    .catch(() => ({ rates: fallbackRates, live: false, loading: false }));
  return ratesRequest;
}

export function useCorridorRates(): RatesState {
  const [state, setState] = useState<RatesState>({ rates: fallbackRates, live: false, loading: true });
  useEffect(() => {
    let active = true;
    void fetchRates().then((next) => { if (active) setState(next); });
    return () => { active = false; };
  }, []);
  return state;
}

export interface Treasury {
  walletAddress: string;
  usdtBalance: string;
  celoBalance: string;
  checkedAt: string;
}

export type TreasuryState =
  | { status: "loading" }
  | { status: "ready"; treasury: Treasury }
  | { status: "error"; message: string };

export function useTreasury(): TreasuryState {
  const [state, setState] = useState<TreasuryState>({ status: "loading" });
  useEffect(() => {
    let active = true;
    fetch("/api/treasury")
      .then((response) => response.json() as Promise<{ onchain?: Treasury; error?: string }>)
      .then((body) => {
        if (!active) return;
        setState(body.onchain
          ? { status: "ready", treasury: body.onchain }
          : { status: "error", message: body.error ?? "Could not read the wallet." });
      })
      .catch(() => { if (active) setState({ status: "error", message: "Could not reach Celo." }); });
    return () => { active = false; };
  }, []);
  return state;
}

type NowClock = {
  intervalMs: number;
  timer: number | undefined;
  listeners: Set<() => void>;
};

const nowClocks = new Map<number, NowClock>();
let watchesVisibility = false;

function tickNow(clock: NowClock) {
  clock.listeners.forEach((listener) => listener());
}

function startNow(clock: NowClock) {
  if (clock.timer !== undefined || document.hidden || clock.listeners.size === 0) return;
  clock.timer = window.setInterval(() => tickNow(clock), clock.intervalMs);
}

function stopNow(clock: NowClock) {
  if (clock.timer === undefined) return;
  window.clearInterval(clock.timer);
  clock.timer = undefined;
}

function syncNowClocks() {
  nowClocks.forEach((clock) => {
    if (document.hidden) stopNow(clock);
    else {
      tickNow(clock);
      startNow(clock);
    }
  });
}

/* All one-second clocks share one interval; hidden tabs do not keep the workspace rendering. */
function subscribeNow(intervalMs: number, listener: () => void) {
  let clock = nowClocks.get(intervalMs);
  if (!clock) {
    clock = { intervalMs, timer: undefined, listeners: new Set() };
    nowClocks.set(intervalMs, clock);
  }
  clock.listeners.add(listener);
  if (!watchesVisibility) {
    document.addEventListener("visibilitychange", syncNowClocks);
    watchesVisibility = true;
  }
  startNow(clock);
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size === 0) {
      stopNow(clock);
      nowClocks.delete(intervalMs);
    }
    if (nowClocks.size === 0 && watchesVisibility) {
      document.removeEventListener("visibilitychange", syncNowClocks);
      watchesVisibility = false;
    }
  };
}

/** Current time, re-rendered on a shared interval. The workspace renders only on the client, so Date.now() is safe here. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => subscribeNow(intervalMs, () => setNow(Date.now())), [intervalMs]);
  return now;
}
