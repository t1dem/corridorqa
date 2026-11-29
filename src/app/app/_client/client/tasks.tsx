"use client";

import Link from "next/link";
import { useState } from "react";
import { IconArrow } from "@/components/icons";
import { useBackend, type TaskSummary } from "../data/backend";
import { hostOf, localAmount, marketFor, relativeTime, TASK_STATUS, timeLeft, usd, type Tone } from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { cx, Loading, s, StatusIcon, toneClass, type StatusKind } from "../ui/ui";
import { reviewable, ReviewActions, Verdict } from "./review";
import css from "./tasks.module.css";
import { Welcome } from "./welcome";

export function needsDecision(task: TaskSummary) {
  const verdict = task.latestVerdict;
  return task.status === "in_review" && !task.latestPayout && verdict !== null && !verdict.reviewDecision
    && (verdict.status === "approved" || verdict.status === "needs_review");
}

type Row = { icon: StatusKind; tone: Tone; line: string; aside?: string };

/** One plain sentence about where a task is and what happens next, for the "In progress" list. */
function liveStatus(task: TaskSummary, now: number): Row {
  const country = marketFor(task.corridor).country;
  if (task.latestPayout?.status === "settling") return { icon: "review", tone: "progress", line: "Sending the payment to the tester" };
  switch (task.status) {
    case "claimed": return task.activeClaim ? {
      icon: "progress", tone: "progress",
      line: `A tester in ${country} is recording`,
      aside: `${timeLeft(task.activeClaim.expiresAt, now)} left, then it goes back to search`,
    } : { icon: "progress", tone: "progress", line: `A tester in ${country} is recording` };
    case "in_review": return { icon: "review", tone: "progress", line: "The agent is checking the video" };
    default: return {
      icon: "open", tone: "neutral",
      line: task.visibility === "public" ? `Looking for a tester in ${country}` : "Waiting for someone with your link",
      aside: `Open ${timeLeft(task.expiresAt, now)} more`,
    };
  }
}

function doneStatus(task: TaskSummary, now: number): Row {
  if (task.status === "paid") {
    return { icon: "done", tone: "ok", line: `Paid ${relativeTime(task.latestPayout?.updatedAt ?? task.updatedAt, now)}` };
  }
  return { icon: "closed", tone: "muted", line: `${TASK_STATUS[task.status].label} ${relativeTime(task.updatedAt, now)}` };
}

const DONE_PREVIEW = 3;

export function TasksScreen() {
  const backend = useBackend();
  const tasks = backend.useTasks();
  const now = useNow(1000);
  const [showAllDone, setShowAllDone] = useState(false);

  if (!tasks) return <Loading />;

  const waiting = tasks.filter(needsDecision);
  const live = tasks.filter((task) => !needsDecision(task) && (
    task.status === "open" || task.status === "claimed" || task.status === "in_review" || task.latestPayout?.status === "settling"
  ));
  const done = tasks.filter((task) => !waiting.includes(task) && !live.includes(task));
  const shownDone = showAllDone ? done : done.slice(0, DONE_PREVIEW);

  if (tasks.length === 0) return <Welcome />;

  return (
    <>
      <div className={s.pageBar}>
        <h1 className={s.pageBarTitle}>Tasks</h1>
      </div>

          {waiting.length > 0 ? (
            <section className={s.section} aria-labelledby="waiting-title">
              <h2 id="waiting-title" className={s.sectionHead}>
                Waiting for you <span className={s.sectionCount}>{waiting.length}</span>
              </h2>
              {waiting.map((task) => <ReviewCard key={task._id} taskId={task._id} />)}
            </section>
          ) : null}

          <section className={s.section} aria-labelledby="live-title">
            <h2 id="live-title" className={s.sectionHead}>
              In progress <span className={s.sectionCount}>{live.length}</span>
            </h2>
            {live.length === 0 ? (
              <p className={css.quiet}>
                Nothing running. <Link href="/app/new" className={s.textLink}>Create a task</Link> to get a tester on it.
              </p>
            ) : (
              <div className={css.rows}>
                {live.map((task) => <TaskRow key={task._id} task={task} status={liveStatus(task, now)} />)}
              </div>
            )}
          </section>

          {done.length > 0 ? (
            <section className={s.section} aria-labelledby="done-title">
              <h2 id="done-title" className={s.sectionHead}>
                Done <span className={s.sectionCount}>{done.length}</span>
              </h2>
              <div className={cx(css.rows, css.rowsDone)}>
                {shownDone.map((task) => <TaskRow key={task._id} task={task} status={doneStatus(task, now)} />)}
              </div>
              {done.length > DONE_PREVIEW ? (
                <button type="button" className={cx(s.btn, s.btnQuiet, css.more)} onClick={() => setShowAllDone((value) => !value)}>
                  {showAllDone ? "Show fewer" : `Show all ${done.length}`}
                </button>
              ) : null}
            </section>
          ) : null}
    </>
  );
}

function TaskRow({ task, status }: { task: TaskSummary; status: Row }) {
  const market = marketFor(task.corridor);
  return (
    <Link href={`/app/tasks/${task._id}`} className={css.row}>
      <StatusIcon kind={status.icon} />
      <span className={css.rowMain}>
        <span className={css.rowTitle}>{task.title}</span>
        <span className={css.rowStatus}>
          <span className={toneClass(status.tone)}>{status.line}</span>
          {status.aside ? <span className={css.rowAside}>{status.aside}</span> : null}
        </span>
      </span>
      <span className={css.rowEnd}>
        <span className={css.rowMoney}>{usd(task.rewardUsdt)}</span>
        <span className={css.rowWhere}>{market.country} · {hostOf(task.targetUrl)}</span>
      </span>
    </Link>
  );
}

/** The inbox card: the video, the agent's verdict and the decision, without leaving the home screen. */
function ReviewCard({ taskId }: { taskId: TaskSummary["_id"] }) {
  const backend = useBackend();
  const task = backend.useTask(taskId);
  const { rates } = useCorridorRates();
  const now = useNow(30_000);
  if (!task) return <div className={cx(css.card, css.cardLoading)} aria-busy />;

  const submission = task.submissions.find((entry) => reviewable(task, entry));
  if (!submission) return null;
  const market = marketFor(task.corridor);
  const local = localAmount(task.corridor, task.rewardUsdt * rates[task.corridor]);

  return (
    <article className={css.card}>
      <div className={css.phone}>
        {submission.videoUrl ? (
          <video src={submission.videoUrl} poster={submission.screenshotUrl ?? undefined}
            controls playsInline preload="metadata" muted />
        ) : <span className={css.noVideo}>Video unavailable</span>}
      </div>
      <div className={css.cardBody}>
        <header className={css.cardHead}>
          <Link href={`/app/tasks/${task._id}`} className={css.cardTitle}>
            {task.title}
            <IconArrow size={15} />
          </Link>
          <p className={css.cardMeta}>
            @{submission.testerHandle} · {[market.city, submission.asnOrg].filter(Boolean).join(" · ")} · {relativeTime(submission.createdAt, now)}
          </p>
        </header>
        <Verdict submission={submission} />
        {submission.aiSummary ? <p className={css.summary}>{submission.aiSummary}</p> : null}
        {submission.testerNotes ? <blockquote className={css.quote}>{submission.testerNotes}</blockquote> : null}
        <div className={css.cardActions}>
          <ReviewActions submission={submission} reward={task.rewardUsdt} local={local} />
        </div>
      </div>
    </article>
  );
}
