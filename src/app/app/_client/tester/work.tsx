"use client";

import Link from "next/link";
import { IconArrow, IconExternal } from "@/components/icons";
import { celoscanTxUrl } from "@/lib/celo-config";
import { localAmount, marketFor, relativeTime, timeLeft, usd, type Tone } from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { useTesterBackend, type MyWork, type WorkPayout, type WorkSubmission } from "../data/tester-backend";
import { CheckList } from "./flow/result";
import { cx, Loading, s, StatusText } from "../ui/ui";
import css from "./work.module.css";

function workStatus(submission: WorkSubmission, payout: WorkPayout | undefined): { label: string; tone: Tone } {
  if (payout?.status === "paid") return { label: "Paid", tone: "ok" };
  if (payout?.status === "settling") return { label: "Settling", tone: "progress" };
  if (payout?.status === "failed") return { label: "Payment failed", tone: "bad" };
  if (submission.reviewDecision === "rejected" || submission.verdictStatus === "rejected_fraud"
    || submission.verdictStatus === "rejected_injection") {
    return { label: "Rejected", tone: "bad" };
  }
  return { label: "Waiting for review", tone: "attention" };
}

export function TesterWorkScreen() {
  const backend = useTesterBackend();
  const work = backend.useMyWork();
  const now = useNow(1000);
  if (!work) return <Loading />;
  const empty = work.claims.length === 0 && work.submissions.length === 0;

  return (
    <>
      <div className={s.pageBar}>
        <h1 className={s.pageBarTitle}>Earnings</h1>
      </div>

      {empty ? (
        <div className={s.emptyState}>
          <h2>Nothing here yet</h2>
          <p>Claim a task, record your screen and send the video. It shows up here with its status and payment.</p>
          <Link href="/app/tester" className={cx(s.btn, s.btnPrimary)}>Find tasks</Link>
        </div>
      ) : (
        <div className={s.stack}>
          {work.claims.map((claim) => (
            <section key={claim._id} className={s.claim} aria-label="Active task">
              <div className={s.claimTop}>
                <div style={{ minWidth: 0 }}>
                  <div className={s.small}>Active task</div>
                  <h2 className={s.h2}>{claim.task.title}</h2>
                </div>
                <span className={s.claimTimeBig} role="timer">{timeLeft(claim.expiresAt, now)}</span>
              </div>
              <div className={s.codeRow}>
                <span className={s.small}>Your code</span>
                <span className={s.codeBig}>{claim.nonce}</span>
              </div>
              <Link href={`/app/tester/tasks/${claim.task._id}`} className={cx(s.btn, s.btnPrimary, css.btnBlockMobile)}>
                Continue and send video <IconArrow size={16} />
              </Link>
            </section>
          ))}

          {work.submissions.length ? (
            <section className={s.stack} style={{ gap: 12 }} aria-label="Sent videos">
              <h2 className={s.h2}>Sent videos</h2>
              <div className={cx(s.card, css.workList)}>
                {work.submissions.map((submission) => (
                  <WorkRow key={submission._id} submission={submission} work={work} now={now} />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </>
  );
}

function WorkRow({ submission, work, now }: { submission: WorkSubmission; work: MyWork; now: number }) {
  const { rates } = useCorridorRates();
  const payout = work.payouts.find((entry) => entry.submissionId === submission._id);
  const status = workStatus(submission, payout);
  const task = submission.task;
  const corridor = task?.corridor;
  const amount = corridor ? payout?.localAmount ?? (task.rewardUsdt * rates[corridor]) : null;

  return (
    <details className={css.workRow}>
      <summary className={css.workSummary}>
        <span style={{ minWidth: 0 }}>
          <span className={css.taskTitle}>{task?.title ?? "Removed task"}</span>
          <span className={css.taskHost}>
            {[corridor ? marketFor(corridor).country : null, relativeTime(submission.createdAt, now)].filter(Boolean).join(" · ")}
          </span>
        </span>
        <span className={css.workAmount}>
          {corridor && amount !== null ? <span>≈ {localAmount(corridor, amount)}</span> : null}
          {task ? <span className={s.muted}>{usd(task.rewardUsdt)}</span> : null}
        </span>
        <span className={css.workStatus}><StatusText tone={status.tone}>{status.label}</StatusText></span>
      </summary>

      <div className={css.workBody}>
        {submission.videoUrl ? (
          <div className={cx(s.videoFrame, css.workFrame)}>
            <video className={s.video} src={submission.videoUrl} controls playsInline muted preload="metadata" />
          </div>
        ) : null}
        <div className={s.stack} style={{ gap: 16, minWidth: 0 }}>
          {submission.reviewDecision === "rejected" && submission.reviewNote ? (
            <div className={s.notice}><span><strong>Client’s note:</strong> {submission.reviewNote}</span></div>
          ) : null}
          <div>
            <div className={s.blockLabel}>Your note</div>
            <blockquote className={s.quote}>{submission.testerNotes}</blockquote>
          </div>
          <div>
            <div className={s.blockLabel}>Checks</div>
            <CheckList checks={submission.verdictChecks} />
          </div>
          {payout?.txHash || payout?.ripioUrl || task?.visibility === "public" ? (
            <div className={s.linkList}>
              {payout?.txHash ? (
                <a className={s.extLink} href={celoscanTxUrl(payout.txHash)} target="_blank" rel="noreferrer">
                  CeloScan <IconExternal size={14} />
                </a>
              ) : null}
              {payout?.ripioUrl ? (
                <a className={s.extLink} href={payout.ripioUrl} target="_blank" rel="noreferrer">
                  Cash out on Ripio <IconExternal size={14} />
                </a>
              ) : null}
              {task?.visibility === "public" ? (
                <Link className={s.textLink} href={`/app/tester/tasks/${task._id}`}>Open task</Link>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </details>
  );
}
