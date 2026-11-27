"use client";

import { formatLocal, shortAddr } from "../model";
import { IconBolt, IconExternal, IconSwap, IconTag, IconWallet } from "../icons";
import type { CorridorView, RailsView } from "./types";
import { MarketChip } from "./ui";

function Dot({ tone }: { tone: "ok" | "warn" | "bad" | "idle" }) {
  return <span className={`dot dot-${tone}`} />;
}

function money(v?: string, digits = 2) {
  if (v === undefined) return "…";
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(digits) : v;
}

export function Settings({ rails, corridors }: { rails: RailsView; corridors: CorridorView[] }) {
  const cap = Number(rails.perMissionCap);
  const week = Number(rails.weeklyCap);
  const liveCount = rails.liveCorridors;

  return (
    <div className="view view-narrow">
      <header className="view-head">
        <h1>Settings</h1>
      </header>

      <section className="set-section">
        <h2 className="set-title">Rails &amp; guardrails</h2>
        <ul className="set-card">
          <li className="set-row">
            <span className="set-icon si-altana">
              <IconWallet size={17} />
            </span>
            <div className="set-main">
              <div className="set-name">
                Altana Smart Wallet <span className="muted mono">{shortAddr(rails.walletAddress)}</span>
              </div>
              <div className="set-status">
                <Dot tone={rails.revoked ? "bad" : "ok"} />
                {rails.revoked ? "Spending key revoked" : `Connected · $${cap}/mission · $${week}/week`}
              </div>
            </div>
            <span className="set-aside num">
              {money(rails.usdtBalance)} USD₮ <span className="muted">· {money(rails.celoBalance, 3)} CELO</span>
            </span>
          </li>
          <li className="set-row">
            <span className="set-icon si-textile">
              <IconSwap size={17} />
            </span>
            <div className="set-main">
              <div className="set-name">
                Textile FX <span className="muted">Corridors</span>
              </div>
              <div className="set-status">
                <Dot tone={liveCount === null ? "idle" : liveCount > 0 ? "ok" : "bad"} />
                {liveCount === null ? "Asking makers for quotes…" : `${liveCount} live ${liveCount === 1 ? "corridor" : "corridors"} on Celo Mainnet`}
              </div>
            </div>
            <span className="set-aside muted">RFQ preview, $0</span>
          </li>
          <li className="set-row">
            <span className="set-icon si-celo">
              <IconTag size={17} />
            </span>
            <div className="set-main">
              <div className="set-name">
                Celo Attribution <span className="muted">ERC-8021</span>
              </div>
              <div className="set-status">
                <Dot tone="ok" />
                <span className="mono">{rails.attribution}</span>&nbsp;active
              </div>
            </div>
            <a className="btn btn-quiet btn-sm" href="/proof" target="_blank" rel="noreferrer">
              Audit
            </a>
          </li>
          <li className="set-row">
            <span className="set-icon si-x402">
              <IconBolt size={17} />
            </span>
            <div className="set-main">
              <div className="set-name">
                usebuy.ai <span className="muted">x402</span>
              </div>
              <div className="set-status">
                <Dot tone={rails.x402Price === null ? "warn" : "ok"} />
                {rails.x402Price === undefined
                  ? "Reading price…"
                  : rails.x402Price === null
                    ? "Price probe unreachable"
                    : `$${Number(rails.x402Price)}/check baseline probe ready`}
              </div>
            </div>
            <a className="btn btn-quiet btn-sm" href="https://usebuy.ai" target="_blank" rel="noreferrer">
              <IconExternal size={13} />
            </a>
          </li>
        </ul>
        <div className="capbar" aria-label="Weekly spend">
          <div className="capbar-track">
            <span style={{ width: `${Math.min(100, (Number(rails.spentThisWeek) / (week || 1)) * 100)}%` }} />
          </div>
          <span className="muted num">
            ${money(rails.spentThisWeek)} of ${money(rails.weeklyCap)} spent this week
          </span>
        </div>
      </section>

      <section className="set-section">
        <h2 className="set-title">Corridors</h2>
        <ul className="set-card">
          {corridors.map((c) => (
            <li className="set-row set-row-tight" key={c.market.symbol}>
              <MarketChip market={c.market} />
              <div className="set-main">
                <div className="set-name">
                  {c.market.country} <span className="muted">· {c.market.symbol}</span>
                </div>
              </div>
              <span className="set-aside num">
                {c.live === null ? (
                  <span className="skeleton" style={{ width: 92 }} />
                ) : c.live ? (
                  <>
                    <span className="muted">$1.20 →</span> {formatLocal(c.amount)} {c.market.symbol}
                  </>
                ) : (
                  <span className="muted">No makers online</span>
                )}
              </span>
              <Dot tone={c.live === null ? "idle" : c.live ? "ok" : "bad"} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
