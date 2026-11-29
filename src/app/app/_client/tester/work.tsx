"use client";

import Link from "next/link";
import { IconExternal } from "@/components/icons";
import { celoscanTxUrl } from "@/lib/celo-config";
import { checkLabel, marketFor, shortAddress, shortDate, timeLeft, type Tone } from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { formatLocal, formatUsd } from "../data/money";
import { useEarnings, type Earnings } from "../data/product";
import { useTesterBackend, type MyWork, type WorkPayout, type WorkSubmission } from "../data/tester-backend";
import { buttonClass, cx, s, Skeleton, toneClass } from "../ui/ui";
import css from "./work.module.css";

interface RowState { label: string; tone: Tone; reason?: string }

function rowState(submission: WorkSubmission, payout: WorkPayout | undefined): RowState {
  if (payout?.status === "paid") return { label: "Paid", tone: "ok" };
  if (payout?.status === "settling") return { label: "Sending", tone: "progress" };
  if (payout?.status === "failed") {
    return { label: "Payment failed", tone: "bad", reason: payout.failureReason ?? "The client can send it again." };
  }
  if (submission.reviewDecision === "rejected") {
    return { label: "Not accepted", tone: "bad", reason: submission.reviewNote ? `“${submission.reviewNote}”` : "The client said no." };
  }
  if (submission.verdictStatus === "rejected_fraud" || submission.verdictStatus === "rejected_injection") {
    const failed = submission.verdictChecks.find((check) => !check.passed && check.severity === "hard");
    return { label: "Not accepted", tone: "bad", reason: failed ? checkLabel(failed) : "The agent blocked the video." };
  }
  return { label: "Waiting for client", tone: "attention" };
}

export function TesterWorkScreen() {
  const backend = useTesterBackend();
  const work = backend.useMyWork();
  const earnings = useEarnings();
  const now = useNow(1000);

  return (
    <>
      <h1 className={css.h1}>Earnings</h1>
      <Totals earnings={earnings} />
      {work?.claims.map((claim) => (
        <p key={claim._id} className={css.hold}>
          <span>
            <strong>{claim.task.title}</strong> is yours for <span className={css.num}>{timeLeft(claim.expiresAt, now)}</span>
          </span>
          <Link href={`/app/tester/tasks/${claim.task._id}`} className={buttonClass("primary", "small")}>Continue</Link>
        </p>
      ))}
      <section className={css.section} aria-labelledby="videos-title">
        <h2 id="videos-title" className={css.sectionTitle}>Videos</h2>
        {!work ? (
          <div aria-busy>{[0, 1, 2].map((index) => <Skeleton key={index} height={20} className={css.rowSkeleton} />)}</div>
        ) : work.submissions.length === 0 ? (
          <div className={css.empty}>
            <p>No videos yet. Take a task, record your screen, and it shows up here with its payment.</p>
            <Link href="/app/tester" className={buttonClass("primary", "large")}>Find tasks</Link>
          </div>
        ) : (
          <ul className={css.list}>
            {work.submissions.map((submission) => <Row key={submission._id} submission={submission} work={work} />)}
          </ul>
        )}
      </section>
    </>
  );
}

/** Local money first, the way testers count it; the USD figure is the small print. */
function Totals({ earnings }: { earnings: Earnings | undefined }) {
  const { rates } = useCorridorRates();
  if (!earnings) {
    return (
      <div className={css.top} aria-busy>
        <div className={css.main}><Skeleton width={90} height={18} /><Skeleton width={200} height={46} /></div>
        <div className={css.stat}><Skeleton width={70} height={18} /><Skeleton width={120} height={26} /></div>
        <div className={css.stat}><Skeleton width={70} height={18} /><Skeleton width={120} height={26} /></div>
      </div>
    );
  }
  const local = (usd: number) => formatLocal(earnings.corridor, usd * rates[earnings.corridor]);
  return (
    <div className={css.top}>
      <div className={css.main}>
        <span className={css.label}>This week</span>
        <span className={cx(css.hero, earnings.weekUsd > 0 && css.earned)}>{local(earnings.weekUsd)}</span>
        <span className={css.sub}>{formatUsd(earnings.weekUsd)} · {earnings.corridor}</span>
      </div>
      <div className={css.stat}>
        <span className={css.label}>On the way</span>
        <span className={css.figure}>{local(earnings.pendingUsd)}</span>
        <span className={css.sub}>Not paid yet</span>
      </div>
      <div className={css.stat}>
        <span className={css.label}>All time</span>
        <span className={css.figure}>{local(earnings.allTimeUsd)}</span>
        <span className={css.sub}>{formatUsd(earnings.allTimeUsd)}</span>
      </div>
    </div>
  );
}

function Row({ submission, work }: { submission: WorkSubmission; work: MyWork }) {
  const { rates } = useCorridorRates();
  const payout = work.payouts.find((entry) => entry.submissionId === submission._id);
  const state = rowState(submission, payout);
  const task = submission.task;
  const amount = task ? payout?.localAmount ?? task.rewardUsdt * rates[task.corridor] : null;

  return (
    <li className={css.row}>
      <span className={css.date}>{shortDate(submission.createdAt)}</span>
      <span className={css.what}>
        {task ? (
          <Link href={`/app/tester/tasks/${task._id}`} className={css.title}>{task.title}</Link>
        ) : <span className={css.title}>Removed task</span>}
        <span className={css.meta}>
          {task ? marketFor(task.corridor).country : null}
          {state.reason ? <span className={toneClass(state.tone)}> · {state.reason}</span> : null}
        </span>
      </span>
      <span className={cx(css.state, toneClass(state.tone))}>{state.label}</span>
      <span className={css.tx}>
        {payout?.txHash ? (
          <a className={s.extLink} href={celoscanTxUrl(payout.txHash)} target="_blank" rel="noreferrer">
            <span className={s.mono}>{shortAddress(payout.txHash)}</span><IconExternal size={13} />
          </a>
        ) : null}
      </span>
      <span className={cx(css.amount, payout?.status === "paid" && css.earned, state.tone === "bad" && css.lost)}>
        {task && amount !== null ? formatLocal(task.corridor, amount) : "—"}
      </span>
    </li>
  );
}
