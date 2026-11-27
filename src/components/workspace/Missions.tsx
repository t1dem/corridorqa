"use client";

import { useEffect, useRef, useState } from "react";
import { MISSION_MARKETS, formatLocal, type Market } from "../model";
import { IconCheck, IconChevron, IconClose, IconExternal, IconPlus } from "../icons";
import type { MissionView } from "./types";
import { CopyButton, MarketChip, testerUrl } from "./ui";

export function Missions({
  missions,
  loading,
  onNew,
}: {
  missions: MissionView[];
  loading: boolean;
  onNew: () => void;
}) {
  return (
    <div className="view">
      <header className="view-head">
        <h1>Missions</h1>
        <button type="button" className="btn btn-quiet" onClick={onNew}>
          <IconPlus size={14} /> New mission
        </button>
      </header>
      <p className="view-lede">Each mission is one link you send to a local tester. They open it on their phone, follow the steps, and get paid when the check passes.</p>

      {loading && missions.length === 0 ? (
        <div className="skel-list">
          {[0, 1, 2].map((i) => (
            <div className="skel-row" key={i}>
              <span className="skeleton" style={{ width: 22, height: 18 }} />
              <span className="skeleton" style={{ width: `${50 - i * 8}%` }} />
            </div>
          ))}
        </div>
      ) : (
        <ul className="card-list">
          {missions.map((m, i) => (
            <li className="mrow" key={`${m.id}-${i}`}>
              <MarketChip market={m.market} />
              <div className="mrow-main">
                <div className="mrow-title">{m.title}</div>
                <div className="mrow-meta">
                  <span>{m.market.city}</span>
                  <span className="sep">·</span>
                  <span className="num">
                    ${m.rewardUsdt} → {m.localAmount} {m.market.symbol}
                  </span>
                  <span className="sep">·</span>
                  <span>
                    {m.checks} {m.checks === 1 ? "check" : "checks"}
                  </span>
                  <span className="sep">·</span>
                  <span>expires {m.expires}</span>
                </div>
              </div>
              <a className="btn btn-ghost btn-sm" href={`/m/${m.id}`} target="_blank" rel="noreferrer" title="Open tester page">
                <IconExternal size={13} />
              </a>
              <CopyButton text={() => testerUrl(m.id)} label="Copy tester link" className="btn btn-quiet btn-sm" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- Market picker (popover, like a model picker) ---------- */

function MarketPicker({ value, onChange, rates }: { value: Market; onChange: (m: Market) => void; rates: Record<string, string | undefined> }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div className="picker" ref={ref}>
      <button type="button" className="picker-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <MarketChip market={value} />
        <span>
          {value.country} <span className="muted">· {value.symbol}</span>
        </span>
        <IconChevron size={13} className={`picker-chev${open ? " up" : ""}`} />
      </button>
      {open && (
        <div className="popover" role="listbox">
          {MISSION_MARKETS.map((m) => (
            <button
              type="button"
              role="option"
              aria-selected={m.code === value.code}
              key={m.code}
              className="pop-item"
              onClick={() => {
                onChange(m);
                setOpen(false);
              }}
            >
              <MarketChip market={m} />
              <span className="pop-main">
                {m.country} <span className="muted">· {m.city}</span>
              </span>
              <span className="pop-aside num">
                {formatLocal(rates[m.symbol] ?? m.demoAmount)} {m.symbol}
              </span>
              <span className="pop-check">{m.code === value.code && <IconCheck size={14} />}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- New mission dialog ---------- */

export interface NewMissionInput {
  targetUrl: string;
  market: Market;
  whatToCheck: string;
  rewardUsdt: string;
}

export function NewMissionDialog({
  onClose,
  onCreate,
  rates,
  demo,
}: {
  onClose: () => void;
  onCreate: (input: NewMissionInput) => Promise<{ id: string } | { error: string }>;
  rates: Record<string, string | undefined>;
  demo: boolean;
}) {
  const [targetUrl, setTargetUrl] = useState("https://");
  const [market, setMarket] = useState<Market>(MISSION_MARKETS[0]);
  const [whatToCheck, setWhatToCheck] = useState("");
  const [reward, setReward] = useState("1.20");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstField.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rewardNum = Number(reward);
  const rewardOk = /^\d+(\.\d{1,2})?$/.test(reward) && rewardNum >= 1 && rewardNum <= 2;
  let urlOk = false;
  try {
    urlOk = /^https?:$/.test(new URL(targetUrl).protocol) && new URL(targetUrl).hostname.includes(".");
  } catch {
    urlOk = false;
  }
  const valid = urlOk && whatToCheck.trim().length >= 10 && rewardOk;
  const local = rates[market.symbol] ?? market.demoAmount;
  const localScaled = formatLocal(String((Number(local.replace(/,/g, "")) * (rewardOk ? rewardNum : 1.2)) / 1.2));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const res = await onCreate({ targetUrl, market, whatToCheck: whatToCheck.trim(), rewardUsdt: Number(reward).toFixed(2) });
    setBusy(false);
    if ("error" in res) setError(res.error);
    else setCreatedId(res.id);
  }

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="nm-title">
        <header className="dialog-head">
          <h2 id="nm-title">{createdId ? "Mission is live" : "New mission"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <IconClose size={15} />
          </button>
        </header>

        {createdId ? (
          <div className="dialog-body">
            <p className="muted">Send this link to a tester in {market.country}. It opens on their phone with the one-time code and a screenshot upload.</p>
            <div className="share">
              <span className="mono">{testerUrl(createdId)}</span>
              <CopyButton text={() => testerUrl(createdId)} label="Copy" className="btn btn-blue btn-sm" />
            </div>
            {demo && <p className="hint">Demo workspace: this link opens the live Brazil mission.</p>}
            <div className="dialog-foot">
              <a className="btn btn-quiet" href={`/m/${createdId}`} target="_blank" rel="noreferrer">
                Open tester page <IconExternal size={13} />
              </a>
              <button type="button" className="btn btn-white" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <form className="dialog-body" onSubmit={submit}>
            <label className="field">
              <span>Site to check</span>
              <input ref={firstField} type="url" value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} placeholder="https://your-store.com/checkout" required />
            </label>
            <div className="field">
              <span>Where</span>
              <MarketPicker value={market} onChange={setMarket} rates={rates} />
            </div>
            <label className="field">
              <span>What to check</span>
              <textarea
                rows={3}
                value={whatToCheck}
                onChange={(e) => setWhatToCheck(e.target.value)}
                placeholder="Open checkout on your phone, pick Pix, and tell us if the total and the pay button look right."
              />
            </label>
            <label className="field field-inline">
              <span>Reward</span>
              <span className="reward">
                <span className="reward-input">
                  $<input inputMode="decimal" value={reward} onChange={(e) => setReward(e.target.value)} aria-label="Reward in USD" />
                </span>
                <span className="muted num">
                  ≈ {localScaled} {market.symbol} · $1–2, capped by Altana
                </span>
              </span>
            </label>
            {error && <p className="form-error">{error}</p>}
            <div className="dialog-foot">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-white" disabled={!valid || busy}>
                {busy ? "Creating…" : "Create mission"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
