"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { IconCheck, IconExternal, IconPause } from "@/components/icons";
import { celoscanAddressUrl, type CorridorSymbol } from "@/lib/celo-config";
import { connectBrowserWallet } from "@/lib/firebase";
import { useBackend, type Payout, type Policy, type TaskSummary } from "../data/backend";
import { CORRIDORS, errorMessage, localAmount, marketFor, shortAddress, shortDate, usd } from "../data/format";
import { useTreasury } from "../data/live-data";
import { SettingRow, SettingsGroup } from "../ui/settings";
import { cx, Dropdown, Loading, s, StatusIcon, useAction, type StatusKind } from "../ui/ui";
import css from "./wallet.module.css";

export function WalletScreen() {
  const backend = useBackend();
  const policy = backend.usePolicy();
  const payouts = backend.usePayouts();
  const tasks = backend.useTasks();
  if (!policy || !payouts || !tasks) return <Loading />;

  return (
    <div className={css.content}>
      <div className={s.pageBar}>
        <h1 className={s.pageBarTitle}>Balance</h1>
      </div>
      <Balance policy={policy} />
      <PayoutList payouts={payouts} tasks={tasks} />
      <LimitsGroup policy={policy} />
      <WalletsGroup policy={policy} />
    </div>
  );
}

/** Money first: what's in the wallet, how to add more, and how much of this week's cap is gone. */
function Balance({ policy }: { policy: Policy }) {
  const treasury = useTreasury();
  const [adding, setAdding] = useState(false);
  const [copied, setCopied] = useState(false);
  const spent = policy.spentThisWeekUsdt;
  const share = policy.weeklyCapUsdt > 0 ? Math.min(100, (spent / policy.weeklyCapUsdt) * 100) : 0;
  const ready = treasury.status === "ready" ? treasury.treasury : null;
  const balance = ready ? Number(ready.usdtBalance) : null;
  const empty = balance !== null && balance < policy.maxPerTaskUsdt;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <section className={css.balance} aria-label="Balance">
      <div className={css.balanceTop}>
        <div>
          <div className={css.statLabel}>Balance</div>
          <div className={css.balanceValue}>
            {balance === null ? "—" : balance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            <span className={css.statUnit}>USD₮</span>
          </div>
          <div className={css.statSub}>
            {ready ? `${Number(ready.celoBalance).toLocaleString("en-US", { maximumFractionDigits: 4 })} CELO for network fees`
              : treasury.status === "error" ? <span className={css.statError}>{treasury.message}</span> : "Reading from Celo…"}
          </div>
        </div>
        <button type="button" className={cx(s.btn, s.btnPrimary, css.addFunds)} aria-expanded={adding} onClick={() => setAdding((value) => !value)}>
          {adding ? "Done" : "Add funds"}
        </button>
      </div>

      {empty && !adding ? (
        <p className={css.balanceWarn}>Not enough to pay a tester. Add USD₮ so your next approved video can be paid.</p>
      ) : null}

      {adding ? (
        <div className={css.deposit}>
          <p>Send <strong>USD₮ on Celo</strong> to your Altana wallet. It shows up here in about a minute.</p>
          {ready ? (
            <div className={css.depositAddress}>
              <span className={s.mono}>{ready.walletAddress}</span>
              <button type="button" className={cx(s.btn, s.btnSmall)}
                onClick={() => void navigator.clipboard.writeText(ready.walletAddress).then(() => setCopied(true))}>
                {copied ? <IconCheck size={13} strokeWidth={2.4} /> : null}{copied ? "Copied" : "Copy"}
              </button>
            </div>
          ) : <p className={css.muted}>The wallet address is loading…</p>}
          <p className={css.muted}>Keep a little CELO there too, it pays the network fee for each payout.</p>
        </div>
      ) : null}

      <div className={css.week}>
        <div className={css.weekLine}>
          <span>Spent this week</span>
          <span><strong>{usd(spent)}</strong> of {usd(policy.weeklyCapUsdt)}</span>
        </div>
        <span className={css.meter} aria-hidden><span className={css.meterFill} style={{ width: `${share}%` }} /></span>
      </div>
    </section>
  );
}

const PAYOUT_STATUS: Record<Payout["status"], { label: string; icon: StatusKind; tone: string }> = {
  settling: { label: "Sending", icon: "progress", tone: css.toneProgress },
  paid: { label: "Paid", icon: "done", tone: css.toneOk },
  failed: { label: "Failed", icon: "closed", tone: css.toneBad },
};

function PayoutList({ payouts, tasks }: { payouts: Payout[]; tasks: TaskSummary[] }) {
  const titleOf = (payout: Payout) => tasks.find((task) => task._id === payout.taskId)?.title ?? "Deleted task";

  return (
    <section className={css.group} aria-labelledby="payouts-title">
      <h2 id="payouts-title" className={css.groupTitle}>
        Payouts <span className={css.groupCount}>{payouts.length}</span>
      </h2>
      <div className={css.panel}>
        {payouts.length === 0 ? (
          <p className={css.none}>No payouts yet. They show up here once a tester’s video is approved.</p>
        ) : payouts.map((payout) => {
          const status = PAYOUT_STATUS[payout.status];
          return (
            <Link key={payout._id} href={`/app/tasks/${payout.taskId}`} className={css.payout}>
              <StatusIcon kind={status.icon} />
              <span className={css.payoutTitle}>{titleOf(payout)}</span>
              <span className={css.payoutTester}>{shortAddress(payout.recipientWallet)}</span>
              <span className={css.payoutDate}>{shortDate(payout.createdAt)}</span>
              <span className={cx(css.payoutStatus, status.tone)}>{status.label}</span>
              <span className={css.payoutMoney}>
                <span>{usd(payout.rewardUsdt)}</span>
                {payout.localAmount !== undefined ? <span className={css.payoutLocal}>{localAmount(payout.corridor, payout.localAmount)}</span> : null}
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

const MODES = [
  { value: "manual", label: "I review first" },
  { value: "auto", label: "Pay automatically" },
] as const satisfies readonly { value: Policy["defaultPayoutMode"]; label: string }[];

function LimitsGroup({ policy }: { policy: Policy }) {
  const backend = useBackend();
  const action = useAction();
  const [maxPerTask, setMaxPerTask] = useState(policy.maxPerTaskUsdt);
  const [weeklyCap, setWeeklyCap] = useState(policy.weeklyCapUsdt);
  const [corridors, setCorridors] = useState<CorridorSymbol[]>(policy.allowedCorridors);
  const [mode, setMode] = useState(policy.defaultPayoutMode);
  const [saved, setSaved] = useState(false);

  const dirty = maxPerTask !== policy.maxPerTaskUsdt || weeklyCap !== policy.weeklyCapUsdt
    || mode !== policy.defaultPayoutMode
    || corridors.length !== policy.allowedCorridors.length
    || corridors.some((corridor) => !policy.allowedCorridors.includes(corridor));

  function edit<T>(set: (value: T) => void) {
    return (value: T) => {
      setSaved(false);
      set(value);
    };
  }

  function toggle(corridor: CorridorSymbol) {
    setSaved(false);
    setCorridors((current) => current.includes(corridor)
      ? current.filter((entry) => entry !== corridor)
      : CORRIDORS.filter((entry) => entry === corridor || current.includes(entry)));
  }

  function discard() {
    setMaxPerTask(policy.maxPerTaskUsdt);
    setWeeklyCap(policy.weeklyCapUsdt);
    setCorridors(policy.allowedCorridors);
    setMode(policy.defaultPayoutMode);
  }

  function save() {
    void action.run(async () => {
      await backend.updatePolicy({ maxPerTaskUsdt: maxPerTask, weeklyCapUsdt: weeklyCap, allowedCorridors: corridors, defaultPayoutMode: mode });
      setSaved(true);
    });
  }

  return (
    <SettingsGroup title="Limits">
      <SettingRow label="Most per task" hint="The wallet refuses a bigger payment." htmlFor="limit-task">
        <MoneyInput id="limit-task" min={1} max={2} step={0.1} value={maxPerTask}
          onChange={edit((value: number) => setMaxPerTask(Math.round(value * 10) / 10))} />
      </SettingRow>
      <SettingRow label="Most per week" hint="Payouts stop once the week’s total gets here." htmlFor="limit-week">
        <MoneyInput id="limit-week" min={1} max={10} step={0.5} value={weeklyCap} onChange={edit(setWeeklyCap)} />
      </SettingRow>
      <SettingRow label="Countries you pay in" hint={corridors.length ? "Testers elsewhere can’t be paid." : "Pick at least one country."}>
        <div className={css.countries} role="group" aria-label="Countries you pay in">
          {CORRIDORS.map((corridor) => {
            const on = corridors.includes(corridor);
            return (
              <button key={corridor} type="button" aria-pressed={on} title={`Paid in ${corridor}`}
                className={cx(css.country, on && css.countryOn)} onClick={() => toggle(corridor)}>
                {on ? <IconCheck size={12} strokeWidth={2.6} /> : null}
                {marketFor(corridor).country}
              </button>
            );
          })}
        </div>
      </SettingRow>
      <SettingRow label="Default for new tasks" htmlFor="default-mode"
        hint={mode === "manual" ? "You approve each video before it’s paid." : "Paid as soon as the video passes every check."}>
        <Dropdown id="default-mode" label="Default for new tasks" value={mode} options={MODES} onChange={edit(setMode)} />
      </SettingRow>

      {dirty || saved || action.error ? (
        <div className={css.saveBar}>
          {action.error ? <span className={css.saveError} role="alert">{action.error}</span>
            : dirty ? <span>Unsaved changes</span>
              : <span className={css.saved} role="status"><IconCheck size={13} strokeWidth={2.4} />Saved</span>}
          {dirty ? (
            <span className={css.saveButtons}>
              <button type="button" className={cx(s.btn, s.btnSmall, s.btnQuiet)} disabled={action.pending} onClick={discard}>Discard</button>
              <button type="button" className={cx(s.btn, s.btnSmall, s.btnPrimary)} disabled={action.pending || !corridors.length}
                onClick={save}>
                Save limits
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
      <SpendingRow policy={policy} />
    </SettingsGroup>
  );
}

/** Dollar amount typed in, clamped to what the wallet policy allows. */
function MoneyInput({ id, min, max, step, value, onChange }: {
  id: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange(value: number): void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const number = Number(draft);
    const next = Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : value;
    setDraft(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <span className={css.money}>
      <span aria-hidden>$</span>
      <input id={id} type="number" inputMode="decimal" min={min} max={max} step={step} value={draft}
        onChange={(event) => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") commit(); }} />
      <span className={css.moneyHint}>up to {usd(max)}</span>
    </span>
  );
}

/** Rarely used and blocks everything, so it sits at the bottom of the limits, not at the top of the page. */
function SpendingRow({ policy }: { policy: Policy }) {
  const backend = useBackend();
  const action = useAction();
  const paused = policy.paused;
  return (
    <SettingRow label={paused ? "Spending is paused" : "Pause all spending"} status={{ state: "idle", error: action.error }}
      hint={paused ? "Testers can’t take your tasks and nothing gets paid." : "Stops new claims and payouts at once. Your tasks stay as they are."}>
      <button type="button" className={cx(s.btn, s.btnSmall, paused ? s.btnPrimary : s.btnDanger)} disabled={action.pending}
        onClick={() => void action.run(() => backend.updatePolicy({ paused: !paused }))}>
        {paused ? null : <IconPause size={14} />}
        {paused ? "Resume spending" : "Pause"}
      </button>
    </SettingRow>
  );
}

function WalletsGroup({ policy }: { policy: Policy }) {
  const treasury = useTreasury();
  const backend = useBackend();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linked = policy.linkedWalletAddress;

  function update(run: () => Promise<unknown>) {
    setPending(true);
    setError(null);
    void run().catch((failure) => setError(errorMessage(failure))).finally(() => setPending(false));
  }

  return (
    <SettingsGroup title="Wallets">
      <SettingRow label="Altana smart wallet" hint="Testers are paid from here, within your limits.">
        {treasury.status === "ready" ? (
          <a className={cx(s.btn, s.btnSmall, css.address)} href={celoscanAddressUrl(treasury.treasury.walletAddress)}
            target="_blank" rel="noreferrer" title="Open on CeloScan">
            <span className={s.mono}>{shortAddress(treasury.treasury.walletAddress)}</span>
            <IconExternal size={13} />
          </a>
        ) : <span className={css.muted}>{treasury.status === "loading" ? "Loading…" : "Unavailable"}</span>}
      </SettingRow>
      <SettingRow label="Your wallet" status={{ state: "idle", error }}
        hint="Link MetaMask or another browser wallet so payments can be traced to you.">
        {linked ? (
          <>
            <a className={cx(s.btn, s.btnSmall, css.address)} href={celoscanAddressUrl(linked)} target="_blank" rel="noreferrer"
              title="Open on CeloScan">
              <span className={s.mono}>{shortAddress(linked)}</span>
              <IconExternal size={13} />
            </a>
            <button type="button" className={cx(s.btn, s.btnSmall, s.btnQuiet)} disabled={pending}
              onClick={() => update(() => backend.updatePolicy({ linkedWalletAddress: null }))}>
              Unlink
            </button>
          </>
        ) : (
          <button type="button" className={cx(s.btn, s.btnSmall, s.btnPrimary)} disabled={pending}
            onClick={() => update(async () => {
              const address = await connectBrowserWallet();
              await backend.updatePolicy({ linkedWalletAddress: address });
            })}>
            Connect wallet
          </button>
        )}
      </SettingRow>
    </SettingsGroup>
  );
}
