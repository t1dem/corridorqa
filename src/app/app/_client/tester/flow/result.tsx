"use client";

import Link from "next/link";
import { isAddress } from "viem";
import { IconExternal, IconFail, IconWarn } from "@/components/icons";
import { buildCashOutUrl, celoscanTxUrl, CORRIDOR_TOKENS } from "@/lib/celo-config";
import { checkLabel, hostOf, shortAddress, shortDate } from "../../data/format";
import { useCorridorRates } from "../../data/live-data";
import { formatLocal } from "../../data/money";
import type { ClaimResult, TesterTask } from "../../data/tester-backend";
import { buttonClass, cx } from "../../ui/ui";
import { usePlayer, VideoPlayer } from "../../ui/video";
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

type Check = NonNullable<TesterTask["submission"]>["verdictChecks"][number];

/** The check an agent rejection is explained by: the first hard one that failed, else the first that failed. */
function leadFailure(task: TesterTask) {
  const submission = task.submission!;
  if (submission.reviewDecision === "rejected") return undefined;
  return submission.verdictChecks.find((check) => !check.passed && check.severity === "hard")
    ?? submission.verdictChecks.find((check) => !check.passed);
}

/** Why it was rejected, in one sentence: the client's note, or the first hard check that failed. */
function rejectReason(task: TesterTask) {
  const submission = task.submission!;
  if (submission.reviewDecision === "rejected") {
    return submission.reviewNote ? `The client said: “${submission.reviewNote}”` : "The client watched it and said no.";
  }
  const failed = leadFailure(task);
  return failed ? `${checkLabel(failed)}: ${failed.detail || "this check failed."}` : "The agent blocked this video.";
}

const TITLE: Record<Outcome, string> = {
  paid: "Paid",
  sending: "Sending your payment",
  waiting: "Waiting for the client",
  rejected: "Rejected",
  failed: "Payment didn’t go through",
};

/** Step 4: the recording next to what it earned: the task, the money, where the money is, and the one thing to do about it. */
export function ResultStep({ task, lastRun, access, onClaimed }: {
  task: TesterTask;
  lastRun: LastRun | null;
  access: TaskAccess;
  onClaimed?(result: ClaimResult): void;
}) {
  const { rates } = useCorridorRates();
  const player = usePlayer(task.submission?.videoDurationSec ?? 0);
  const submission = task.submission;
  if (!submission) return null;
  const outcome = outcomeOf(task);
  const payout = task.payout;
  const quote = lastRun?.verification.fxPreview?.buyAmountHuman;
  const amount = payout?.localAmount ?? (quote ? Number(quote.replace(/,/g, "")) : task.rewardUsdt * rates[task.corridor]);
  const cashOutUrl = payout?.ripioUrl ?? lastRun?.verification.ripioUrl ?? (isAddress(submission.testerWallet)
    ? buildCashOutUrl({ corridor: task.corridor, humanAmount: amount.toFixed(2), recipientAddress: submission.testerWallet })
    : null);
  const canRetry = outcome === "rejected" && task.status === "open";
  // A tester only needs the checks that didn't pass: what to fix next time, or what the client is going to look at.
  // The one the rejection sentence already names isn't repeated.
  const lead = outcome === "rejected" ? leadFailure(task) : undefined;
  const flagged = outcome === "rejected" || (outcome === "waiting" && submission.verdictStatus !== "approved")
    ? submission.verdictChecks.filter((check) => !check.passed && check !== lead) : [];
  const cashOut = outcome === "paid" && cashOutUrl
    ? { ...CORRIDOR_TOKENS[task.corridor].cashOut, url: cashOutUrl }
    : null;
  const more = <Link href="/app/tester" className={buttonClass(cashOut || canRetry ? "quiet" : "primary", "large", css.primary)}>Find more tasks</Link>;

  let text: string;
  if (outcome === "paid") text = `It’s in your wallet ${shortAddress(submission.testerWallet)}.`;
  else if (outcome === "sending") text = "Your video passed. The money usually lands within a minute.";
  else if (outcome === "waiting") {
    text = submission.verdictStatus === "approved"
      ? "Your video passed every check. The client pays after a quick look."
      : "Some checks need a person. The client will watch your video and decide.";
  } else if (outcome === "failed") {
    const reason = payout?.failureReason?.trim();
    text = reason ? `${/[.!?…]$/.test(reason) ? reason : `${reason}.`} The client can check your payment.`
      : "Your video was accepted. The client can check your payment.";
  } else text = rejectReason(task);

  // The preview carries a still for each video; a live one shows its own first frame.
  const poster = "screenshotUrl" in submission && typeof submission.screenshotUrl === "string" ? submission.screenshotUrl : undefined;

  return (
    <div className={css.resultPage}>
      {submission.videoUrl ? (
        <VideoPlayer player={player} src={poster ? submission.videoUrl : `${submission.videoUrl}#t=0.5`} poster={poster}
          markers={[]} label="Your recording" className={css.recording}
          morph={{ name: `video-${submission._id}`, share: "video-morph video-grow" }} />
      ) : null}
      <div className={css.screen}>
        <header className={cx(css.result, css[`result_${outcome}`])}>
          <p className={css.resultState}>{TITLE[outcome]}</p>
          {outcome !== "rejected" ? (
            <span className={cx(css.resultPay, outcome === "paid" && css.earned)}>
              {outcome === "paid" ? "" : "≈ "}{formatLocal(task.corridor, amount)}
            </span>
          ) : null}
          <h1 className={css.stepTitle}>{task.title}</h1>
          <p className={cx(css.resultText, outcome === "rejected" && css.resultReason)}>{text}</p>
          {outcome === "rejected" ? (
            <p className={css.facts}>{canRetry ? "The task is still open, so you can try again." : "This task can’t be tried again."}</p>
          ) : null}
          <p className={css.facts}>Sent {shortDate(submission.createdAt)} · {hostOf(task.targetUrl)}</p>
          {payout?.txHash ? (
            <a className={css.txLink} href={celoscanTxUrl(payout.txHash)} target="_blank" rel="noreferrer">
              See the transfer on CeloScan <IconExternal size={14} />
            </a>
          ) : null}
        </header>

        <div className={cx(css.action, css.resultAction)}>
          {cashOut ? (
            <a className={buttonClass("primary", "large", css.primary)} href={cashOut.url} target="_blank" rel="noreferrer">
              Cash out on {cashOut.provider} <IconExternal size={16} />
            </a>
          ) : null}
          {canRetry ? <ClaimButton task={task} access={access} onClaimed={onClaimed} label="Try again" /> : null}
          {more}
        </div>
        {cashOut?.note ? <p className={css.facts}>{cashOut.note}</p> : null}

        {flagged.length ? (
          <section className={css.checks}>
            <h2 className={css.checksTitle}>
              {outcome === "waiting" ? "What the client will look at" : lead ? "Also didn’t pass" : "What didn’t pass"}
            </h2>
            <CheckList checks={flagged} />
          </section>
        ) : null}
      </div>
    </div>
  );
}

/** Only checks that didn't pass reach this list: the tester never needs the green ones. */
function CheckList({ checks }: { checks: Check[] }) {
  return (
    <ul className={css.checkList}>
      {checks.map((check) => {
        const hard = check.severity === "hard";
        const Icon = hard ? IconFail : IconWarn;
        return (
          <li key={check.id} className={hard ? css.checkBad : css.checkSoft}>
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
