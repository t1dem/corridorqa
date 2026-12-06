"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { stringToHex } from "viem";
import { IconCheck, IconCopy, IconExternal, IconPause } from "@/components/icons";
import { celoscanTxUrl, type CorridorSymbol } from "@/lib/celo-config";
import { connectBrowserWallet, ensureBrowserWalletOnCelo } from "@/lib/browser-wallet";
import { useBackend, type ClientBalance, type LedgerEntry, type Policy, type TaskSummary, type WalletLinkChallenge } from "../data/backend-core";
import { CORRIDORS, errorMessage, marketFor, shortAddress, shortDate } from "../data/format";
import { formatUsd } from "../data/money";
import { PREVIEW_WALLET } from "../data/preview/product-seed";
import { SettingRow, type SaveStatus } from "../ui/settings";
import { useToast } from "../ui/toast";
import { Button, Chip, cx, s, Segmented, Skeleton, useAction } from "../ui/ui";
import css from "./wallet.module.css";

export function WalletScreen() {
  const backend = useBackend();
  const policy = backend.usePolicy();
  const balance = backend.useBalance();
  const tasks = backend.useTasks();
  const me = backend.useMe();
  const [panel, setPanel] = useState<"add" | "withdraw" | null>(null);
  const holding = me && tasks ? tasks.filter((task) => task.ownerId === me._id && holds(task)).length : undefined;

  return (
    <>
      <h1 className={css.h1}>Balance</h1>
      {policy?.paused ? <Paused /> : null}
      <section className={css.top} aria-label="Your balance">
        {balance ? (
          <p className={css.main}>
            <span className={css.hero}>{formatUsd(balance.availableUsdt)}</span>
            <span className={css.label}>available</span>
          </p>
        ) : <Skeleton width={260} height={60} />}
        <dl className={css.more}>
          <div title="Held for your open checks. It comes back if nobody records.">
            <dt>Reserved</dt>
            <dd>
              {balance ? formatUsd(balance.reservedUsdt) : "…"}
              {holding ? <span className={css.of}> in {holding} {holding === 1 ? "check" : "checks"}</span> : null}
            </dd>
          </div>
          <div>
            <dt>This week</dt>
            <dd>
              {policy ? <>{formatUsd(policy.spentThisWeekUsdt)}<span className={css.of}> of {formatUsd(policy.weeklyCapUsdt)}</span></> : "…"}
            </dd>
          </div>
        </dl>
      </section>
      {balance?.pendingWithdrawal ? (
        <p className={css.pending} role="status">
          Sending {formatUsd(balance.pendingWithdrawal.amountUsdt)} to <span className={s.mono}>{shortAddress(balance.pendingWithdrawal.toAddress)}</span>.
          Withdrawals are sent by hand; the transaction shows in the history once it’s on Celo.
        </p>
      ) : null}
      <div className={css.actions}>
        <Button variant={panel === "add" ? "secondary" : "primary"} size="large" className={css.add} aria-expanded={panel === "add"}
          onClick={() => setPanel((value) => value === "add" ? null : "add")}>
          {panel === "add" ? "Close" : "Add funds"}
        </Button>
        {balance && canWithdraw(balance) ? (
          <Button variant="secondary" size="large" className={css.add} aria-expanded={panel === "withdraw"}
            onClick={() => setPanel((value) => value === "withdraw" ? null : "withdraw")}>
            {panel === "withdraw" ? "Close" : "Withdraw"}
          </Button>
        ) : null}
      </div>

      {panel === "add" && balance ? <AddFunds balance={balance} /> : null}
      {panel === "withdraw" && balance && canWithdraw(balance) ? <Withdraw balance={balance} onDone={() => setPanel(null)} /> : null}

      <History />
      {policy ? <Limits policy={policy} /> : null}
    </>
  );
}

/** The server takes the whole available balance, from $1, back to the linked wallet, one request at a time. */
function canWithdraw(balance: ClientBalance) {
  return balance.linkedWalletAddress !== null && balance.availableUsdt >= 1 && !balance.pendingWithdrawal;
}

function Withdraw({ balance, onDone }: { balance: ClientBalance; onDone(): void }) {
  const backend = useBackend();
  const action = useAction();
  const amount = formatUsd(balance.availableUsdt);
  return (
    <section className={cx(css.funds, css.fundsSigned)} aria-label="Withdraw">
      <div className={css.fundAction}>
        <h2 className={css.sendTitle}>Withdraw {amount} to {shortAddress(balance.linkedWalletAddress!)}</h2>
        <p>
          Your whole available balance goes back to the wallet you deposit from. Money held for open checks stays.
          Withdrawals are sent by hand, so it can take a while.
        </p>
        <div className={s.formActions}>
          <Button variant="primary" size="large" disabled={action.pending}
            onClick={() => void action.run(async () => { await backend.requestWithdrawal(); onDone(); })}>
            {action.pending ? "Requesting…" : `Withdraw ${amount}`}
          </Button>
          <Button variant="quiet" disabled={action.pending} onClick={onDone}>Cancel</Button>
        </div>
        {action.error ? <p className={css.error} role="alert">{action.error}</p> : null}
      </div>
    </section>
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
    challenge ? `Connected ${shortAddress(challenge.address)}` : "Connect the wallet you’ll send from",
    "Sign a message to prove it’s yours",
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
      await ensureBrowserWalletOnCelo(wallet);
      const signed = await wallet.request({ method: "personal_sign", params: [stringToHex(challenge.message), challenge.address] });
      if (typeof signed !== "string") throw new Error("The wallet didn’t return a signature.");
      signature = signed;
    }
    await backend.linkWallet({ nonce: challenge.nonce, signature });
    setChallenge(null);
  });

  // Once the wallet is signed only the sending is left: no finished steps, no numbers.
  if (stage === 2) {
    return (
      <section className={cx(css.funds, css.fundsSigned)} aria-label="Add funds">
        <div className={css.fundAction}>
          <h2 className={css.sendTitle}>{steps[2]}</h2>
          <Deposit from={linked!} to={balance.treasuryAddress ?? (preview ? PREVIEW_WALLET.treasury : null)} />
        </div>
      </section>
    );
  }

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
        ) : (
          <>
            <p>Your wallet shows a message with your account and a code. Signing it costs nothing and moves no money.</p>
            <div className={s.formActions}>
              <Button variant="primary" size="large" disabled={action.pending} onClick={sign}>
                {action.pending ? "Waiting for the signature…" : "Sign message"}
              </Button>
              <Button variant="quiet" disabled={action.pending} onClick={() => setChallenge(null)}>Use another wallet</Button>
            </div>
          </>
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
      <p>Send USD₮ on Celo only from <span className={s.mono}>{shortAddress(from)}</span>. Money from another wallet or chain can’t be matched to you.</p>
      <div className={css.address}>
        <span className={s.mono}>{to}</span>
        <Button size="small" onClick={() => void navigator.clipboard.writeText(to).then(() => setCopied(true))}>
          {copied ? <IconCheck size={14} strokeWidth={2.4} /> : <IconCopy size={14} />}{copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <div className={css.checkRow}>
        <Button disabled={action.pending} className={css.checkNow} onClick={() => void action.run(async () => {
          const scan = await backend.checkDeposit();
          toast(scan.caughtUp === false
            ? "Still catching up to Celo. Try again in a few minutes."
            : "Checked Celo. Anything that arrived is in the history.");
        })}>
          {action.pending ? "Checking…" : "Check now"}
        </Button>
      </div>
      {action.error ? <p className={css.error} role="alert">{action.error}</p> : null}
    </>
  );
}

const KIND_TEXT: Record<LedgerEntry["kind"], string> = {
  deposit: "Deposit", payout: "Paid to tester", return: "Returned", withdrawal: "Withdrawn", fee: "Network fee",
};

const OUTGOING = new Set<LedgerEntry["kind"]>(["payout", "withdrawal", "fee"]);

function kindText(entry: LedgerEntry) {
  if (entry.kind !== "withdrawal") return KIND_TEXT[entry.kind];
  if (entry.withdrawalStatus === "requested") return "Withdrawal, sending";
  if (entry.withdrawalStatus === "cancelled") return "Withdrawal cancelled";
  return KIND_TEXT.withdrawal;
}

function History() {
  const backend = useBackend();
  const entries = backend.useLedgerHistory();

  return (
    <section className={css.section} aria-labelledby="history-title">
      <h2 id="history-title" className={css.sectionTitle}>History</h2>
      {!entries ? (
        <div aria-busy>{[0, 1, 2].map((index) => <Skeleton key={index} height={20} className={css.rowSkeleton} />)}</div>
      ) : entries.length === 0 ? (
        <p className={css.none}>No money in or out yet.</p>
      ) : (
        <ul className={css.history}>
          {entries.map((entry) => (
            <li key={entry.id} className={css.entry}>
              <span className={css.date}>{shortDate(entry.recordedAt)}</span>
              <span className={css.what}>
                <span className={css.kind}>{kindText(entry)}</span>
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
              {entry.withdrawalStatus === "cancelled" ? (
                // The money came back to the balance, so the row nets to nothing.
                <span className={cx(css.amount, css.amountVoid)}>{formatUsd(entry.amountUsdt)}</span>
              ) : (
                <span className={cx(css.amount, !OUTGOING.has(entry.kind) && css.amountIn)}>
                  {OUTGOING.has(entry.kind) ? "−" : "+"}{formatUsd(entry.amountUsdt)}
                </span>
              )}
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

/** Saves one policy field the moment it changes, like Settings: no Save button, and nothing to read unless it fails. */
function usePolicySave() {
  const backend = useBackend();
  const [status, setStatus] = useState<SaveStatus>({ error: null });
  const save = useCallback(async (patch: Parameters<typeof backend.updatePolicy>[0]) => {
    setStatus({ error: null });
    try {
      await backend.updatePolicy(patch);
      return true;
    } catch (failure) {
      setStatus({ error: errorMessage(failure) });
      return false;
    }
  }, [backend]);
  return { status, save };
}

/**
 * Rarely touched, so closed by default; the summary line says what they are now. Each limit saves as soon as it
 * changes. Pause sits apart under the card: it stops everything, so it isn't one more limit in the list.
 */
function Limits({ policy }: { policy: Policy }) {
  const perCheck = usePolicySave();
  const perWeek = usePolicySave();
  const countries = usePolicySave();
  const modeSave = usePolicySave();
  // Shown at once while the save runs; the policy from the server takes over when it lands.
  const [corridors, setCorridors] = useState<CorridorSymbol[] | null>(null);
  const [mode, setMode] = useState<Policy["defaultPayoutMode"] | null>(null);
  const shownCorridors = corridors ?? policy.allowedCorridors;

  function toggle(corridor: CorridorSymbol) {
    const next = shownCorridors.includes(corridor)
      ? shownCorridors.filter((entry) => entry !== corridor)
      : CORRIDORS.filter((entry) => entry === corridor || shownCorridors.includes(entry));
    if (!next.length) return;
    setCorridors(next);
    void countries.save({ allowedCorridors: next }).finally(() => setCorridors(null));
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
        <SettingRow label="Most per check" htmlFor="limit-task" status={perCheck.status} hint="Your wallet allows up to $2.00. Use at most six decimal places.">
          <MoneyInput id="limit-task" min={1} max={2} step={0.000001} value={policy.maxPerTaskUsdt}
            onChange={(value) => void perCheck.save({ maxPerTaskUsdt: value })} />
        </SettingRow>
        <SettingRow label="Most per week" htmlFor="limit-week" status={perWeek.status} hint="Your wallet allows up to $10.00. Use at most six decimal places.">
          <MoneyInput id="limit-week" min={1} max={10} step={0.5} value={policy.weeklyCapUsdt}
            onChange={(value) => void perWeek.save({ weeklyCapUsdt: value })} />
        </SettingRow>
        <SettingRow label="Countries" status={countries.status}>
          <div className={css.countries} role="group" aria-label="Countries you pay in">
            {CORRIDORS.map((corridor) => {
              const on = shownCorridors.includes(corridor);
              return (
                <Chip key={corridor} selected={on} onClick={() => toggle(corridor)}
                  disabled={on && shownCorridors.length === 1} title={on && shownCorridors.length === 1 ? "Keep at least one country" : undefined}>
                  {on ? <IconCheck size={13} strokeWidth={2.4} /> : null}
                  {marketFor(corridor).country}
                </Chip>
              );
            })}
          </div>
        </SettingRow>
        <SettingRow label="New checks" status={modeSave.status}>
          <Segmented label="Default for new checks" value={mode ?? policy.defaultPayoutMode} options={MODES}
            onChange={(next) => {
              setMode(next);
              void modeSave.save({ defaultPayoutMode: next }).finally(() => setMode(null));
            }} />
        </SettingRow>
      </div>
      <div className={cx(css.limitsBody, css.pausePanel)}>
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
    const rounded = Math.round(number * 1e6) / 1e6;
    const next = Number.isFinite(number) ? Math.min(max, Math.max(min, rounded)) : value;
    setDraft(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <span className={css.money}>
      <span aria-hidden>$</span>
      <input id={id} type="number" inputMode="decimal" min={min} max={max} step={step} value={draft}
        onChange={(event) => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") commit(); }} />
    </span>
  );
}

function PauseRow({ policy }: { policy: Policy }) {
  const backend = useBackend();
  const action = useAction();
  const paused = policy.paused;
  return (
    <SettingRow label={paused ? "Spending is paused" : "Pause all spending"} status={{ error: action.error }}
      hint={paused ? "Testers can’t take your checks and nothing gets paid." : "Stops new holds and payments."}>
      <Button variant={paused ? "primary" : "danger"} size="small" disabled={action.pending}
        onClick={() => void action.run(() => backend.updatePolicy({ paused: !paused }))}>
        {paused ? null : <IconPause size={14} />}
        {paused ? "Resume spending" : "Pause"}
      </Button>
    </SettingRow>
  );
}
