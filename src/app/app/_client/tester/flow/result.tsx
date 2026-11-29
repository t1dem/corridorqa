"use client";

import Link from "next/link";
import { isAddress } from "viem";
import { IconExternal, IconFail, IconOk, IconWarn } from "@/components/icons";
import { buildRipioOffRampUrl, celoscanTxUrl, CORRIDOR_TOKENS } from "@/lib/celo-config";
import { checkLabel, localAmount, shortAddress, usd } from "../../data/format";
import { useCorridorRates } from "../../data/live-data";
import type { ClaimResult, TesterTask } from "../../data/tester-backend";
import { cx, s } from "../../ui/ui";
import css from "./flow.module.css";
import { ClaimButton } from "./overview";
import type { LastRun, TaskAccess } from "./shared";

function resultHeadline(task: TesterTask): { title: string; text: string; tone: "ok" | "attention" | "bad" } {
  const submission = task.submission;
  const payout = task.payout;
  if (!submission) return { title: "", text: "", tone: "attention" };
  if (submission.verdictStatus === "rejected_fraud" || submission.verdictStatus === "rejected_injection") {
    return { title: "Not accepted", text: "The agent blocked this video. See the failed checks below.", tone: "bad" };
  }
  if (submission.reviewDecision === "rejected") {
    return {
      title: "Not accepted",
      text: submission.reviewNote ? `The client rejected the video: “${submission.reviewNote}”` : "The client rejected the video.",
      tone: "bad",
    };
  }
  if (payout?.status === "paid") return { title: "Paid", text: "The payment reached your wallet.", tone: "ok" };
  if (payout?.status === "failed") {
    return { title: "Payment failed", text: "The video was accepted, but the payment didn’t go through. The client has been told.", tone: "bad" };
  }
  if (payout) return { title: "Verified & queued for payout", text: "Your video passed. The payment is on its way.", tone: "ok" };
  return {
    title: "Waiting for client review",
    text: submission.verdictStatus === "approved"
      ? "Your video passed every check. The client pays after a quick look."
      : "Some checks need a person to look. The client will watch your video and decide.",
    tone: "attention",
  };
}

export function ResultCard({ task, lastRun, access, onClaimed }: {
  task: TesterTask;
  lastRun: LastRun | null;
  access: TaskAccess;
  onClaimed?(result: ClaimResult): void;
}) {
  const { rates } = useCorridorRates();
  const submission = task.submission;
  if (!submission) return null;
  const headline = resultHeadline(task);
  const payout = task.payout;
  const quote = lastRun?.verification.fxPreview?.buyAmountHuman;
  const amount = payout?.localAmount ?? (quote ? Number(quote.replace(/,/g, "")) : task.rewardUsdt * rates[task.corridor]);
  const ripio = payout?.ripioUrl ?? lastRun?.verification.ripioUrl ?? (CORRIDOR_TOKENS[task.corridor].ripioSupported
    && isAddress(submission.testerWallet)
    ? buildRipioOffRampUrl({ corridor: task.corridor, humanAmount: amount.toFixed(2), recipientAddress: submission.testerWallet })
    : null);
  const rejected = headline.tone === "bad" && headline.title === "Not accepted";
  const canRetry = rejected && task.status === "open";
  const failed = submission.verdictChecks.filter((check) => !check.passed).length;

  return (
    <section className={cx(s.card, s.cardPad, s.stack)}>
      <div className={cx(css.resultHead, css[`result_${headline.tone}`])}>
        <span className={css.resultIcon}>
          {headline.tone === "ok" ? <IconOk size={26} /> : headline.tone === "bad" ? <IconFail size={26} /> : <IconWarn size={26} />}
        </span>
        <div>
          <h2 className={css.resultTitle}>{headline.title}</h2>
          <p className={s.muted}>{headline.text}</p>
        </div>
      </div>

      {!rejected ? (
        <div className={css.resultPay}>
          <div className={s.summaryLabel}>{payout?.status === "paid" ? "You got" : "You’ll get"}</div>
          <div className={s.payoutAmount}>≈ {localAmount(task.corridor, amount)}</div>
          <p className={cx(s.muted, s.small)}>
            {usd(task.rewardUsdt)} USD₮ to <span className={s.mono}>{shortAddress(submission.testerWallet)}</span>
          </p>
          <div className={s.linkList}>
            {payout?.txHash ? (
              <a className={s.extLink} href={celoscanTxUrl(payout.txHash)} target="_blank" rel="noreferrer">
                CeloScan <IconExternal size={14} />
              </a>
            ) : null}
            {ripio ? (
              <a className={s.extLink} href={ripio} target="_blank" rel="noreferrer">
                Cash out on Ripio <IconExternal size={14} />
              </a>
            ) : null}
          </div>
        </div>
      ) : null}

      {submission.aiSummary ? (
        <div>
          <div className={s.blockLabel}>What the agent saw</div>
          <p>{submission.aiSummary}</p>
        </div>
      ) : null}

      <div>
        <div className={s.blockLabel}>
          Checks: {submission.verdictChecks.length - failed} of {submission.verdictChecks.length} passed
        </div>
        <CheckList checks={submission.verdictChecks} />
      </div>

      {canRetry ? (
        <ClaimButton task={task} access={access} onClaimed={onClaimed} label="Claim again for 20 min" />
      ) : null}
      <div className={s.formActions}>
        {access.kind === "task" ? <Link href="/app/tester/work" className={s.btn}>My work</Link> : null}
        <Link href="/app/tester" className={cx(s.btn, s.btnQuiet)}>Find more tasks</Link>
      </div>
    </section>
  );
}

export function CheckList({ checks }: { checks: { id: string; label: string; passed: boolean; severity: "hard" | "soft"; detail: string }[] }) {
  return (
    <ul className={s.checks}>
      {checks.map((check) => {
        const tone = check.passed ? s.checkPass : check.severity === "hard" ? s.checkFail : s.checkSoftFail;
        const Icon = check.passed ? IconOk : check.severity === "hard" ? IconFail : IconWarn;
        return (
          <li key={check.id} className={cx(s.check, tone)}>
            <Icon size={20} />
            <span>
              <span className={s.checkLabel}>{checkLabel(check)}</span>
              {check.detail ? <span className={s.checkDetail}>{check.detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
