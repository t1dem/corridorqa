"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { isAddress } from "viem";
import { IconCheck, IconCopy, IconExternal, IconFail, IconOk, IconWarn } from "@/components/icons";
import { marketByCode } from "@/components/model";
import { buildRipioOffRampUrl, celoscanTxUrl } from "@/lib/celo-config";
import { useBackend, type Submission, type TaskDetail } from "../data/backend";
import {
  checkLabel, hostOf, localAmount, marketFor, relativeTime, shortAddress, TASK_STATUS, timeLeft, usd, type Tone,
} from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { cx, Loading, s, StatusIcon, StatusText, toneClass, useAction, type StatusKind } from "../ui/ui";
import { reviewable, ReviewActions, Verdict } from "./review";
import css from "./task-detail.module.css";

const CLAIM_MS = 20 * 60 * 1000;

export function TaskDetailScreen({ taskId }: { taskId: string }) {
  const backend = useBackend();
  const task = backend.useTask(taskId);

  if (task === undefined) return <Loading />;
  if (task === null) {
    return (
      <>
        <Crumbs />
        <div className={s.emptyState}>
          <h2>Task not found</h2>
          <p>It may have been removed, or the link is wrong.</p>
          <Link href="/app" className={s.btn}>Back to tasks</Link>
        </div>
      </>
    );
  }
  return <TaskView task={task} />;
}

function Crumbs({ children }: { children?: ReactNode }) {
  return (
    <div className={cx(s.pageBar, css.bar)}>
      <Link href="/app" className={s.crumbLink}>
        <span className={css.backArrow} aria-hidden>←</span>Tasks
      </Link>
      {children ? <div className={s.pageBarEnd}>{children}</div> : null}
    </div>
  );
}

function statusOf(task: TaskDetail, waiting: boolean): { kind: StatusKind; label: string; tone: Tone } {
  if (waiting) return { kind: "attention", label: "Waiting for your decision", tone: "attention" };
  const status = TASK_STATUS[task.status];
  switch (task.status) {
    case "open": return { kind: "open", label: "Looking for a tester", tone: "neutral" };
    case "claimed": return { kind: "progress", label: "Tester recording", tone: "progress" };
    case "in_review": return { kind: "review", label: "Agent checking", tone: "progress" };
    case "paid": return { kind: "done", label: "Paid", tone: "ok" };
    default: return { kind: "closed", label: status.label, tone: "muted" };
  }
}

function TaskView({ task }: { task: TaskDetail }) {
  const now = useNow(1000);
  const { rates } = useCorridorRates();
  const market = marketFor(task.corridor);
  const claim = task.activeClaim?.status === "held" ? task.activeClaim : null;
  const local = localAmount(task.corridor, task.payout?.localAmount ?? task.rewardUsdt * rates[task.corridor]);
  const waiting = task.submissions.find((submission) => reviewable(task, submission)) ?? null;
  const past = task.submissions.filter((submission) => submission !== waiting);
  const status = statusOf(task, Boolean(waiting));
  const checklist = task.checklistPrompt.split("\n").map((line) => line.trim()).filter(Boolean);
  const openForTesters = task.status === "open" && task.expiresAt > now;

  return (
    <div className={css.page}>
      <Crumbs>
        <TaskActions task={task} />
      </Crumbs>

      <header className={css.head}>
        <span className={cx(css.status, toneClass(status.tone))}>
          <StatusIcon kind={status.kind} />{status.label}
        </span>
        <h1 className={css.title}>{task.title}</h1>
        <p className={css.meta}>
          <span>{market.country}, {market.city}</span>
          <span><strong>{usd(task.rewardUsdt)}</strong> ≈ {local}</span>
          <span>{task.payoutMode === "manual" ? "Paid after your review" : "Paid automatically on a clean video"}</span>
          <a href={task.targetUrl} target="_blank" rel="noreferrer" className={css.metaLink}>
            {hostOf(task.targetUrl)}<IconExternal size={13} />
          </a>
        </p>
      </header>

      {waiting ? (
        <ReviewBlock task={task} submission={waiting} local={local} now={now} />
      ) : claim ? (
        <section className={cx(css.state, css.stateProgress)} aria-label="Tester recording">
          <div className={css.stateTop}>
            <strong>A tester in {market.country} is recording</strong>
            <span className={css.stateTime}>{timeLeft(claim.expiresAt, now)} left</span>
          </div>
          <div className={css.meter} aria-hidden>
            <div className={css.meterFill}
              style={{ width: `${Math.min(100, Math.max(0, ((now - claim.createdAt) / CLAIM_MS) * 100))}%` }} />
          </div>
          <p>
            The video must show the code <span className={css.code}>{claim.nonce}</span>. If the 20 minutes run out,
            the task goes back to other testers on its own.
          </p>
        </section>
      ) : openForTesters ? (
        <section className={css.state} aria-label="Looking for a tester">
          <div className={css.stateTop}>
            <strong>{task.visibility === "public" ? `Looking for a tester in ${market.country}` : "Waiting for someone with your link"}</strong>
            <span className={css.stateTime}>Open {timeLeft(task.expiresAt, now)} more</span>
          </div>
          <p>
            {task.visibility === "public"
              ? `Every tester who is in ${market.country} right now sees it in their list. The first one to take it gets 20 minutes to record.`
              : "It isn’t in the public list. Send the link to the people you want; the first one to open it gets 20 minutes to record."}
          </p>
          {task.visibility !== "public" ? <CopyLinkButton task={task} /> : null}
        </section>
      ) : null}

      <section className={css.block} aria-labelledby="checklist-title">
        <h2 id="checklist-title" className={s.sectionHead}>What the tester checks</h2>
        <ol className={css.steps}>
          {checklist.map((line, index) => <li key={index}>{line}</li>)}
        </ol>
      </section>

      {task.payout ? <PayoutSection task={task} local={local} /> : null}

      {past.length > 0 ? (
        <section className={css.block} aria-labelledby="videos-title">
          <h2 id="videos-title" className={s.sectionHead}>
            {waiting ? "Earlier videos" : "Videos"} <span className={s.sectionCount}>{past.length}</span>
          </h2>
          {past.map((submission) => <PastVideo key={submission._id} submission={submission} now={now} />)}
        </section>
      ) : null}

      {task.visibility === "public" && openForTesters ? (
        <p className={css.footNote}>
          Want someone specific? <CopyLinkButton task={task} quiet /> and send it to them.
        </p>
      ) : null}
    </div>
  );
}

function ReviewBlock({ task, submission, local, now }: { task: TaskDetail; submission: Submission; local: string; now: number }) {
  const country = marketByCode(submission.countryCode)?.country;
  return (
    <section className={css.review} aria-label="Video waiting for your decision">
      <div className={css.phone}>
        {submission.videoUrl ? (
          <video src={submission.videoUrl} poster={submission.screenshotUrl ?? undefined} controls playsInline preload="metadata" />
        ) : <span className={css.noVideo}>Video unavailable</span>}
      </div>
      <div className={css.reviewBody}>
        <p className={css.reviewWho}>
          <strong>@{submission.testerHandle}</strong>
          {" · "}{[country, submission.asnOrg, relativeTime(submission.createdAt, now)].filter(Boolean).join(" · ")}
        </p>
        <Verdict submission={submission} />
        {submission.aiSummary ? (
          <div className={css.say}>
            <h3>What the agent saw</h3>
            <p>{submission.aiSummary}</p>
          </div>
        ) : null}
        {submission.testerNotes ? (
          <div className={css.say}>
            <h3>Tester’s note</h3>
            <blockquote>{submission.testerNotes}</blockquote>
          </div>
        ) : null}
        <Checks submission={submission} />
        <div className={css.reviewActions}>
          <ReviewActions submission={submission} reward={task.rewardUsdt} local={local} size="large" />
        </div>
      </div>
    </section>
  );
}

/** Failed checks are always listed; the passing ones fold away behind one line. */
function Checks({ submission }: { submission: Submission }) {
  const failed = submission.verdictChecks.filter((check) => !check.passed);
  const passed = submission.verdictChecks.filter((check) => check.passed);
  const row = (check: Submission["verdictChecks"][number]) => {
    const tone: Tone = check.passed ? "ok" : check.severity === "hard" ? "bad" : "attention";
    const Icon = check.passed ? IconOk : check.severity === "hard" ? IconFail : IconWarn;
    return (
      <li key={check.id} className={css.check}>
        <span className={toneClass(tone)}><Icon size={16} /></span>
        <span>
          <span className={css.checkLabel}>{checkLabel(check)}</span>
          {check.detail ? <span className={css.checkDetail}>{check.detail}</span> : null}
        </span>
      </li>
    );
  };
  return (
    <div className={css.checks}>
      {failed.length > 0 ? <ul>{failed.map(row)}</ul> : null}
      {passed.length > 0 ? (
        <details className={css.passed}>
          <summary>{passed.length} {passed.length === 1 ? "check" : "checks"} passed</summary>
          <ul>{passed.map(row)}</ul>
        </details>
      ) : null}
    </div>
  );
}

function PastVideo({ submission, now }: { submission: Submission; now: number }) {
  const country = marketByCode(submission.countryCode)?.country;
  return (
    <article className={css.past}>
      <div className={cx(css.phone, css.phoneSmall)}>
        {submission.videoUrl ? (
          <video src={submission.videoUrl} poster={submission.screenshotUrl ?? undefined} controls playsInline preload="metadata" />
        ) : <span className={css.noVideo}>Video unavailable</span>}
      </div>
      <div className={css.reviewBody}>
        <p className={css.reviewWho}>
          <strong>@{submission.testerHandle}</strong>
          {" · "}{[country, submission.asnOrg, relativeTime(submission.createdAt, now)].filter(Boolean).join(" · ")}
        </p>
        {submission.reviewDecision ? (
          <StatusText tone={submission.reviewDecision === "approved" ? "ok" : "bad"}>
            {submission.reviewDecision === "approved" ? "You approved this video" : "You rejected this video"}
          </StatusText>
        ) : <Verdict submission={submission} />}
        {submission.reviewNote ? <p className={css.muted}>Your note: {submission.reviewNote}</p> : null}
        {submission.aiSummary ? <p>{submission.aiSummary}</p> : null}
        <Checks submission={submission} />
      </div>
    </article>
  );
}

function CopyLinkButton({ task, quiet }: { task: TaskDetail; quiet?: boolean }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = () => void navigator.clipboard.writeText(`${window.location.origin}/t/${task.linkSecret}`).then(() => setCopied(true));
  if (quiet) {
    return <button type="button" className={s.textLink} onClick={copy}>{copied ? "Link copied" : "Copy a direct link"}</button>;
  }
  return (
    <button type="button" className={cx(s.btn, css.copy)} onClick={copy}>
      {copied ? <IconCheck size={14} strokeWidth={2.4} /> : <IconCopy size={14} />}
      {copied ? "Copied" : "Copy tester link"}
    </button>
  );
}

function TaskActions({ task }: { task: TaskDetail }) {
  const backend = useBackend();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  const canCancel = task.status === "open" || task.status === "claimed";
  const canReopen = task.status === "cancelled" || task.status === "expired";
  if (!canCancel && !canReopen) return null;

  return (
    <>
      {action.error ? <span className={css.barError} role="alert">{action.error}</span> : null}
      {canReopen ? (
        <button type="button" className={cx(s.btn, s.btnPrimary)} disabled={action.pending}
          onClick={() => void action.run(() => backend.reopenTask(task._id))}>
          Reopen for 48 h
        </button>
      ) : confirming ? (
        <>
          <button type="button" className={cx(s.btn, s.btnQuiet)} onClick={() => setConfirming(false)}>Keep it</button>
          <button type="button" className={cx(s.btn, s.btnDanger)} disabled={action.pending}
            onClick={() => void action.run(async () => {
              await backend.cancelTask(task._id);
              setConfirming(false);
            })}>
            Yes, cancel task
          </button>
        </>
      ) : (
        <button type="button" className={cx(s.btn, s.btnQuiet)} onClick={() => setConfirming(true)}>Cancel task</button>
      )}
    </>
  );
}

const PAYOUT_STATUS: Record<NonNullable<TaskDetail["payout"]>["status"], { label: string; tone: Tone }> = {
  settling: { label: "Sending to the tester", tone: "progress" },
  paid: { label: "Paid", tone: "ok" },
  failed: { label: "Payment failed", tone: "bad" },
};

function PayoutSection({ task, local }: { task: TaskDetail; local: string }) {
  const backend = useBackend();
  const payout = task.payout;
  if (!payout) return null;
  const status = PAYOUT_STATUS[payout.status];
  const ripio = payout.ripioUrl ?? (isAddress(payout.recipientWallet) && payout.localAmount
    ? buildRipioOffRampUrl({
      corridor: payout.corridor,
      humanAmount: payout.localAmount.toFixed(2),
      recipientAddress: payout.recipientWallet,
    })
    : null);

  return (
    <section className={css.block} aria-labelledby="payout-title">
      <h2 id="payout-title" className={s.sectionHead}>Payment</h2>
      <div className={css.payout}>
        <div className={css.payoutMain}>
          <StatusText tone={status.tone}>{status.label}</StatusText>
          <span><strong>{local}</strong> · {usd(payout.rewardUsdt)} to <span className={s.mono}>{shortAddress(payout.recipientWallet)}</span></span>
        </div>
        <div className={css.payoutLinks}>
          {payout.txHash ? (
            <a className={css.metaLink} href={celoscanTxUrl(payout.txHash)} target="_blank" rel="noreferrer">
              CeloScan<IconExternal size={13} />
            </a>
          ) : backend.mode === "preview" && payout.status === "paid" ? (
            <span className={css.muted}>Sample payment, nothing on chain</span>
          ) : null}
          {ripio ? (
            <a className={css.metaLink} href={ripio} target="_blank" rel="noreferrer">
              Cash out on Ripio<IconExternal size={13} />
            </a>
          ) : null}
        </div>
        {payout.error ? <p className={css.payoutError}>{payout.error}</p> : null}
      </div>
    </section>
  );
}
