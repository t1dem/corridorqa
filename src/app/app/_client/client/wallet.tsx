"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { stringToHex } from "viem";
import { IconCheck, IconCopy, IconExternal, IconPause } from "@/components/icons";
import { celoscanTxUrl, type CorridorSymbol } from "@/lib/celo-config";
import { connectBrowserWallet } from "@/lib/firebase";
import { useBackend, type ClientBalance, type LedgerEntry, type Policy, type TaskSummary, type WalletLinkChallenge } from "../data/backend";
import { CORRIDORS, marketFor, shortAddress, shortDate } from "../data/format";
import { formatUsd } from "../data/money";
import { PREVIEW_WALLET } from "../data/preview/product-seed";
import { SettingRow } from "../ui/settings";
import { useToast } from "../ui/toast";
import { Button, Chip, cx, Dropdown, s, Skeleton, useAction } from "../ui/ui";
import css from "./wallet.module.css";

export function WalletScreen() {
  const backend = useBackend();
  const policy = backend.usePolicy();
  const balance = backend.useBalance();
  const tasks = backend.useTasks();
  const me = backend.useMe();
  const [adding, setAdding] = useState(false);
  const holding = me && tasks ? tasks.filter((task) => task.ownerId === me._id && holds(task)).length : undefined;

  return (
    <>
      <h1 className={css.h1}>Balance</h1>
      {policy?.paused ? <Paused /> : null}
      <section className={css.top} aria-label="Your balance">
        <div className={css.main}>
          <span className={css.label}>Available</span>
          {balance ? <span className={css.hero}>{formatUsd(balance.availableUsdt)}</span> : <Skeleton width={180} height={48} />}
          <Button variant={adding ? "secondary" : "primary"} className={css.add} aria-expanded={adding}
            onClick={() => setAdding((value) => !value)}>
            {adding ? "Close" : "Add funds"}
          </Button>
        </div>
        <div className={css.stat}>
          <span className={css.label}>Reserved in open checks</span>
          {balance ? <span className={css.figure}>{formatUsd(balance.reservedUsdt)}</span> : <Skeleton width={90} height={28} />}
          <span className={css.sub}>
            {holding === undefined ? " " : holding === 0 ? "No open checks" : `${holding} ${holding === 1 ? "check" : "checks"}, returned if nobody records`}
          </span>
        </div>
        <div className={css.stat}>
          <span className={css.label}>Spent this week</span>
          {policy ? (
            <span className={css.figure}>{formatUsd(policy.spentThisWeekUsdt)}<span className={css.of}> of {formatUsd(policy.weeklyCapUsdt)}</span></span>
          ) : <Skeleton width={150} height={28} />}
          <span className={css.meter} aria-hidden>
            <span style={{ transform: `scaleX(${policy && policy.weeklyCapUsdt > 0 ? Math.min(1, policy.spentThisWeekUsdt / policy.weeklyCapUsdt) : 0})` }} />
          </span>
        </div>
      </section>

      {adding && balance ? <AddFunds balance={balance} /> : null}

      <History />
      {policy ? <Limits policy={policy} /> : null}
    </>
  );
}

/** Open, held or in review and not paid yet: the reward sits in "reserved". */
function holds(task: TaskSummary) {
  return (task.status === "open" || task.status === "claimed" || task.status === "in_review") && task.latestPayout?.status !== "paid";
}

function Paused() {
  const backend = useBackend();
  const action = useAction();
  return (
    <div className={css.paused} role="status">
      <span><strong>Spending is paused.</strong> Testers can’t take your checks and nothing gets paid.</span>
      <Button size="small" disabled={action.pending} onClick={() => void action.run(() => backend.updatePolicy({ paused: false }))}>
        {action.pending ? "Resuming…" : "Resume"}
      </Button>
      {action.error ? <span className={css.error} role="alert">{action.error}</span> : null}
    </div>
  );
}

type BrowserWallet = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };

function browserWallet() {
  return (window as Window & { ethereum?: BrowserWallet }).ethereum;
}

/**
 * Deposits are credited only from a wallet the client proved is theirs: connect it, sign a message
 * (no transaction, no fee), then send USD₮ on Celo from it to the platform address.
 * The preview has no browser wallet, so it uses a sample address and a sample signature.
 */
function AddFunds({ balance }: { balance: ClientBalance }) {
  const backend = useBackend();
  const preview = backend.mode === "preview";
  const action = useAction();
  const [challenge, setChallenge] = useState<(WalletLinkChallenge & { address: string }) | null>(null);
  const linked = balance.linkedWalletAddress;
  const stage = linked ? 2 : challenge ? 1 : 0;
  const steps = [
    linked ? `Connected ${shortAddress(linked)}` : challenge ? `Connected ${shortAddress(challenge.address)}` : "Connect the wallet you’ll send from",
    linked ? "Signed, the wallet is yours" : "Sign a message to prove it’s yours",
    "Send USD₮ on Celo to your deposit address",
  ];

  const connect = () => void action.run(async () => {
    const address = preview && !browserWallet() ? PREVIEW_WALLET.client : await connectBrowserWallet();
    const next = await backend.requestWalletLink(address);
    setChallenge({ ...next, address: address.toLowerCase() });
  });

  const sign = () => void action.run(async () => {
    if (!challenge) return;
    const wallet = browserWallet();
    let signature = "preview";
    if (!preview || wallet) {
      if (!wallet) throw new Error("No browser wallet found.");
      const signed = await wallet.request({ method: "personal_sign", params: [stringToHex(challenge.message), challenge.address] });
      if (typeof signed !== "string") throw new Error("The wallet didn’t return a signature.");
      signature = signed;
    }
    await backend.linkWallet({ nonce: challenge.nonce, signature });
    setChallenge(null);
  });

  return (
    <section className={css.funds} aria-label="Add funds">
      <ol className={css.fundSteps}>
        {steps.map((text, index) => (
          <li key={index} className={cx(index === stage && css.now, index < stage && css.done)}>
            <span className={css.fundMark} aria-hidden>{index < stage ? <IconCheck size={14} strokeWidth={2.4} /> : index + 1}</span>
            {text}
          </li>
        ))}
      </ol>
      <div className={css.fundAction}>
        {stage === 0 ? (
          <>
            <p>Use MetaMask or any wallet on Celo. Only money sent from this wallet is credited to you.</p>
            <Button variant="primary" size="large" disabled={action.pending} onClick={connect}>
              {action.pending ? "Waiting for the wallet…" : "Connect wallet"}
            </Button>
          </>
        ) : stage === 1 ? (
          <>
            <p>Your wallet shows a message with your account and a code. Signing it costs nothing and moves no money.</p>
            <div className={s.formActions}>
              <Button variant="primary" size="large" disabled={action.pending} onClick={sign}>
                {action.pending ? "Waiting for the signature…" : "Sign message"}
              </Button>
              <Button variant="quiet" disabled={action.pending} onClick={() => setChallenge(null)}>Use another wallet</Button>
            </div>
          </>
        ) : (
          <Deposit from={linked!} to={balance.treasuryAddress ?? (preview ? PREVIEW_WALLET.treasury : null)} />
        )}
        {action.error ? <p className={css.error} role="alert">{action.error}</p> : null}
      </div>
    </section>
  );
}

function Deposit({ from, to }: { from: string; to: string | null }) {
  const backend = useBackend();
  const toast = useToast();
  const action = useAction();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!to) return <p>Deposits aren’t set up on this server yet, so there’s no address to send to.</p>;

  return (
    <>
      <p>Send only from <span className={s.mono}>{shortAddress(from)}</span>. Money from any other wallet can’t be matched to you.</p>
      <div className={css.address}>
        <span className={s.mono}>{to}</span>
        <Button size="small" onClick={() => void navigator.clipboard.writeText(to).then(() => setCopied(true))}>
          {copied ? <IconCheck size={14} strokeWidth={2.4} /> : <IconCopy size={14} />}{copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <div className={css.checkRow}>
        <Button disabled={action.pending} className={css.checkNow} onClick={() => void action.run(async () => {
          await backend.checkDeposit();
          toast("Checked Celo. Anything that arrived is in the history.");
        })}>
          {action.pending ? "Checking…" : "Check now"}
        </Button>
        <span>We also check every few minutes on our own.</span>
      </div>
      {action.error ? <p className={css.error} role="alert">{action.error}</p> : null}
    </>
  );
}

const KIND_TEXT: Record<LedgerEntry["kind"], string> = { deposit: "Deposit", payout: "Paid to tester", return: "Returned" };

function History() {
  const backend = useBackend();
  const entries = backend.useLedgerHistory();

  return (
    <section className={css.section} aria-labelledby="history-title">
      <h2 id="history-title" className={css.sectionTitle}>History</h2>
      {!entries ? (
        <div aria-busy>{[0, 1, 2].map((index) => <Skeleton key={index} height={20} className={css.rowSkeleton} />)}</div>
      ) : entries.length === 0 ? (
        <p className={css.none}>No money in or out yet. Deposits, payments to testers and returned rewards show up here.</p>
      ) : (
        <ul className={css.history}>
          {entries.map((entry) => (
            <li key={entry.id} className={css.entry}>
              <span className={css.date}>{shortDate(entry.recordedAt)}</span>
              <span className={css.what}>
                <span className={css.kind}>{KIND_TEXT[entry.kind]}</span>
                {entry.taskId && entry.taskTitle ? (
                  <Link href={`/app/tasks/${entry.taskId}`} className={css.task}>{entry.taskTitle}</Link>
                ) : null}
              </span>
              <span className={css.tx}>
                {entry.txHash ? (
                  <a className={s.extLink} href={celoscanTxUrl(entry.txHash)} target="_blank" rel="noreferrer">
                    <span className={s.mono}>{shortAddress(entry.txHash)}</span><IconExternal size={13} />
                  </a>
                ) : null}
              </span>
              <span className={cx(css.amount, entry.kind !== "payout" && css.amountIn)}>
                {entry.kind === "payout" ? "−" : "+"}{formatUsd(entry.amountUsdt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const MODES = [
  { value: "manual", label: "I review first" },
  { value: "auto", label: "Pay automatically" },
] as const satisfies readonly { value: Policy["defaultPayoutMode"]; label: string }[];

/** Rarely touched, so closed by default; the summary line says what they are now. */
function Limits({ policy }: { policy: Policy }) {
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

  const summary = [
    `${formatUsd(policy.maxPerTaskUsdt)} per check`,
    `${formatUsd(policy.weeklyCapUsdt)} a week`,
    policy.allowedCorridors.length === CORRIDORS.length ? "all countries"
      : `${policy.allowedCorridors.length} ${policy.allowedCorridors.length === 1 ? "country" : "countries"}`,
    ...(policy.paused ? ["paused"] : []),
  ].join(" · ");

  return (
    <details className={css.limits}>
      <summary className={css.limitsSummary}>
        <span className={css.sectionTitle}>Limits and pause</span>
        <span className={css.limitsNow}>{summary}</span>
      </summary>
      <div className={css.limitsBody}>
        <SettingRow label="Most per check" hint="A bigger reward can’t be published." htmlFor="limit-task">
          <MoneyInput id="limit-task" min={1} max={2} step={0.1} value={maxPerTask}
            onChange={edit((value: number) => setMaxPerTask(Math.round(value * 10) / 10))} />
        </SettingRow>
        <SettingRow label="Most per week" hint="Payments stop once the week’s total gets here." htmlFor="limit-week">
          <MoneyInput id="limit-week" min={1} max={10} step={0.5} value={weeklyCap} onChange={edit(setWeeklyCap)} />
        </SettingRow>
        <SettingRow label="Countries" hint={corridors.length ? undefined : "Pick at least one country."}>
          <div className={css.countries} role="group" aria-label="Countries you pay in">
            {CORRIDORS.map((corridor) => (
              <Chip key={corridor} selected={corridors.includes(corridor)} onClick={() => toggle(corridor)}>
                {marketFor(corridor).country}
              </Chip>
            ))}
          </div>
        </SettingRow>
        <SettingRow label="New checks" htmlFor="default-mode">
          <Dropdown id="default-mode" label="Default for new checks" value={mode} options={MODES} onChange={edit(setMode)} />
        </SettingRow>
        {dirty || saved || action.error ? (
          <div className={css.saveBar}>
            {action.error ? <span className={css.error} role="alert">{action.error}</span>
              : dirty ? <span>Unsaved changes</span>
                : <span className={css.saved} role="status"><IconCheck size={13} strokeWidth={2.4} />Saved</span>}
            {dirty ? (
              <span className={css.saveButtons}>
                <Button variant="quiet" size="small" disabled={action.pending} onClick={discard}>Discard</Button>
                <Button variant="primary" size="small" disabled={action.pending || !corridors.length}
                  onClick={() => void action.run(async () => {
                    await backend.updatePolicy({ maxPerTaskUsdt: maxPerTask, weeklyCapUsdt: weeklyCap, allowedCorridors: corridors, defaultPayoutMode: mode });
                    setSaved(true);
                  })}>
                  {action.pending ? "Saving…" : "Save limits"}
                </Button>
              </span>
            ) : null}
          </div>
        ) : null}
        <PauseRow policy={policy} />
      </div>
    </details>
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
      <span className={css.moneyHint}>up to {formatUsd(max)}</span>
    </span>
  );
}

function PauseRow({ policy }: { policy: Policy }) {
  const backend = useBackend();
  const action = useAction();
  const paused = policy.paused;
  return (
    <SettingRow label={paused ? "Spending is paused" : "Pause all spending"} status={{ state: "idle", error: action.error }}
      hint={paused ? "Testers can’t take your checks and nothing gets paid." : "Stops new holds and payments at once. Checks stay as they are."}>
      <Button variant={paused ? "primary" : "danger"} size="small" disabled={action.pending}
        onClick={() => void action.run(() => backend.updatePolicy({ paused: !paused }))}>
        {paused ? null : <IconPause size={14} />}
        {paused ? "Resume spending" : "Pause"}
      </Button>
    </SettingRow>
  );
}
