"use client";

import Link from "next/link";
import { isAddress } from "viem";
import { IconExternal, IconFail, IconOk, IconWarn } from "@/components/icons";
import { buildRipioOffRampUrl, celoscanTxUrl, CORRIDOR_TOKENS } from "@/lib/celo-config";
import { checkLabel, shortAddress } from "../../data/format";
import { useCorridorRates } from "../../data/live-data";
import { formatLocal, formatUsd } from "../../data/money";
import type { ClaimResult, TesterTask } from "../../data/tester-backend";
import { buttonClass, cx } from "../../ui/ui";
import css from "./flow.module.css";
import { ClaimButton } from "./overview";
import type { LastRun, TaskAccess } from "./shared";

type Outcome = "paid" | "sending" | "waiting" | "rejected" | "failed";

function outcomeOf(task: TesterTask): Outcome {
  const submission = task.submission!;
  if (submission.verdictStatus === "rejected_fraud" || submission.verdictStatus === "rejected_injection"
    || submission.reviewDecision === "rejected") return "rejected";
  if (task.payout?.status === "paid") return "paid";
  if (task.payout?.status === "failed") return "failed";
  if (task.payout) return "sending";
  return "waiting";
}

/** Why it was rejected, in one sentence: the client's note, or the first hard check that failed. */
function rejectReason(task: TesterTask) {
  const submission = task.submission!;
  if (submission.reviewDecision === "rejected") {
    return submission.reviewNote ? `The client said: “${submission.reviewNote}”` : "The client watched it and said no.";
  }
  const failed = submission.verdictChecks.find((check) => !check.passed && check.severity === "hard")
    ?? submission.verdictChecks.find((check) => !check.passed);
  return failed ? `${checkLabel(failed)}: ${failed.detail || "this check failed."}` : "The agent blocked this video.";
}

const TITLE: Record<Outcome, string> = {
  paid: "Paid",
  sending: "Sending your payment",
  waiting: "Waiting for the client",
  rejected: "Not accepted",
  failed: "Payment didn’t go through",
};

/** Step 4: one headline that says where the money is, then the one thing to do about it. */
export function ResultStep({ task, lastRun, access, onClaimed }: {
  task: TesterTask;
  lastRun: LastRun | null;
  access: TaskAccess;
  onClaimed?(result: ClaimResult): void;
}) {
  const { rates } = useCorridorRates();
  const submission = task.submission;
  if (!submission) return null;
  const outcome = outcomeOf(task);
  const payout = task.payout;
  const quote = lastRun?.verification.fxPreview?.buyAmountHuman;
  const amount = payout?.localAmount ?? (quote ? Number(quote.replace(/,/g, "")) : task.rewardUsdt * rates[task.corridor]);
  const ripio = payout?.ripioUrl ?? lastRun?.verification.ripioUrl ?? (CORRIDOR_TOKENS[task.corridor].ripioSupported
    && isAddress(submission.testerWallet)
    ? buildRipioOffRampUrl({ corridor: task.corridor, humanAmount: amount.toFixed(2), recipientAddress: submission.testerWallet })
    : null);
  const canRetry = outcome === "rejected" && task.status === "open";
  const passed = submission.verdictChecks.filter((check) => check.passed).length;
  const cashOut = outcome === "paid" && ripio;
  const more = <Link href="/app/tester" className={buttonClass(cashOut || canRetry ? "quiet" : "primary", "large", css.primary)}>Find more tasks</Link>;

  let text: string;
  if (outcome === "paid") text = `It’s in your wallet ${shortAddress(submission.testerWallet)}.`;
  else if (outcome === "sending") text = "Your video passed. The money usually lands within a minute.";
  else if (outcome === "waiting") {
    text = submission.verdictStatus === "approved"
      ? "Your video passed every check. The client pays after a quick look."
      : "Some checks need a person. The client will watch your video and decide.";
  } else if (outcome === "failed") {
    text = `${payout?.failureReason ? `${payout.failureReason}. ` : ""}Your video was accepted. The client has been told and can send it again.`;
  } else text = rejectReason(task);

  return (
    <div className={css.screen}>
      <header className={cx(css.result, css[`result_${outcome}`])}>
        <span className={css.resultIcon} aria-hidden>
          {outcome === "paid" ? <IconOk size={28} /> : outcome === "rejected" || outcome === "failed" ? <IconFail size={28} /> : <IconWarn size={28} />}
        </span>
        <h1 className={css.stepTitle}>{TITLE[outcome]}</h1>
        <p className={css.facts}>{task.title}</p>
        {outcome !== "rejected" ? (
          <div className={css.pay}>
            <span className={cx(css.payLocal, outcome === "paid" && css.earned)}>{formatLocal(task.corridor, amount)}</span>
            <span className={css.paySub}>{formatUsd(task.rewardUsdt)} · {task.corridor}</span>
          </div>
        ) : null}
        <p className={css.resultText}>{text}</p>
        {outcome === "rejected" ? (
          <p className={css.facts}>{canRetry ? "The task is still open, so you can try again." : "This task can’t be tried again."}</p>
        ) : null}
        {payout?.txHash ? (
          <a className={css.txLink} href={celoscanTxUrl(payout.txHash)} target="_blank" rel="noreferrer">
            See the transfer on CeloScan <IconExternal size={14} />
          </a>
        ) : null}
      </header>

      <div className={css.action}>
        {cashOut ? (
          <a className={buttonClass("primary", "large", css.primary)} href={ripio} target="_blank" rel="noreferrer">
            Cash out on Ripio <IconExternal size={16} />
          </a>
        ) : null}
        {canRetry ? <ClaimButton task={task} access={access} onClaimed={onClaimed} label="Try again" /> : null}
        {more}
      </div>

      <details className={css.checks}>
        <summary>What the agent checked · {passed} of {submission.verdictChecks.length} passed</summary>
        {submission.aiSummary ? <p className={css.summary}>{submission.aiSummary}</p> : null}
        <CheckList checks={submission.verdictChecks} />
      </details>
    </div>
  );
}

export function CheckList({ checks }: { checks: { id: string; label: string; passed: boolean; severity: "hard" | "soft"; detail: string }[] }) {
  return (
    <ul className={css.checkList}>
      {checks.map((check) => {
        const Icon = check.passed ? IconOk : check.severity === "hard" ? IconFail : IconWarn;
        return (
          <li key={check.id} className={check.passed ? undefined : check.severity === "hard" ? css.checkBad : css.checkSoft}>
            <Icon size={18} />
            <span>
              {checkLabel(check)}
              {check.detail ? <span className={css.checkDetail}>{check.detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
