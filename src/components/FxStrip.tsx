"use client";

import { useEffect, useState } from "react";
import type { TextilePreviewQuote } from "@/lib/textile-fx";
import { ACTIVE_MARKETS, rateFromAmount } from "./model";

function useCorridors() {
  const [quotes, setQuotes] = useState<TextilePreviewQuote[] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function loadQuotes() {
      try {
        const response = await fetch("/api/corridors?amount=1.20", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Could not load FX quotes.");
        const result: { corridors: TextilePreviewQuote[] } = await response.json();
        if (!controller.signal.aborted) setQuotes(result.corridors);
      } catch {
        if (!controller.signal.aborted) setQuotes([]);
      }
    }
    void loadQuotes();
    return () => controller.abort();
  }, []);

  const corridors = ACTIVE_MARKETS.map((market) => {
    const quote = quotes?.find((entry) => entry.corridor === market.symbol && entry.status === "preview");
    return { market, rate: rateFromAmount(quote?.buyAmountHuman ?? market.demoAmount) };
  });

  return { corridors, live: quotes?.some((quote) => quote.status === "preview") ?? null };
}

/* The strip is a plain equirectangular window: 95°W → 125°E, 22°N → 42°S. */
const LON_MIN = -95;
const LON_MAX = 125;
const LAT_MAX = 22;
const LAT_MIN = -42;
const MERIDIANS = [-90, -60, -30, 0, 30, 60, 90, 120];

const x = (lon: number) => ((lon - LON_MIN) / (LON_MAX - LON_MIN)) * 100;
const y = (lat: number) => ((LAT_MAX - lat) / (LAT_MAX - LAT_MIN)) * 100;
const deg = (v: number, pos: string, neg: string) => `${Math.abs(v).toFixed(1)}°${v >= 0 ? pos : neg}`;

/** Live Textile FX rates for each corridor, pinned to the tester city on a quiet coordinate grid. */
export function FxStrip() {
  const { corridors, live } = useCorridors();

  return (
    <section className="fx" aria-label="Textile FX corridors">
      <div className="fx-caption">
        <span className={`fx-live${live ? " is-live" : ""}`} aria-hidden />
        <span>{live === null ? "Fetching Textile FX…" : live ? "Textile FX · live indicative" : "Textile FX · last known"}</span>
        <span className="dim">1 USD₮ on Celo →</span>
      </div>

      <div className="fx-map">
        <div className="fx-equator" style={{ top: `${y(0)}%` }}>
          <span>0°</span>
        </div>
        {MERIDIANS.map((lon) => (
          <span key={lon} className="fx-meridian" style={{ left: `${x(lon)}%` }}>
            {lon === 0 ? "0°" : `${Math.abs(lon)}°${lon < 0 ? "W" : "E"}`}
          </span>
        ))}
        {corridors.map(({ market: m, rate }) => (
          <div key={m.symbol} className={`fx-pin${x(m.lon) > 80 ? " is-left" : ""}`} style={{ left: `${x(m.lon)}%`, top: `${y(m.lat)}%` }}>
            <span className="fx-dot" aria-hidden />
            <span className="fx-label">
              <span className="fx-pair mono">USD₮ → {m.symbol}</span>
              <b className="mono num">{rate}</b>
              <span className="fx-city">
                {m.city} <span className="mono">{deg(m.lat, "N", "S")}</span>
              </span>
            </span>
          </div>
        ))}
      </div>

      <ul className="fx-list">
        {corridors.map(({ market: m, rate }) => (
          <li key={m.symbol}>
            <span className="fx-pair mono">USD₮ → {m.symbol}</span>
            <b className="mono num">{rate}</b>
            <span className="fx-city">{m.city}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
