"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, ViewTransition } from "react";
import { IconExternal } from "@/components/icons";
import { celoscanTxUrl } from "@/lib/celo-config";
import { checkLabel, shortAddress, shortDate, timeLeft, type Tone } from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { formatLocal } from "../data/money";
import { useShellNetwork } from "../data/pending";
import { useEarnings, useTaskMatches, type Earnings } from "../data/product";
import { useTesterBackend, type MyWork, type WorkPayout, type WorkSubmission } from "../data/tester-backend";
import { buttonClass, cx, s, Skeleton, toneClass } from "../ui/ui";
import { TaskCard } from "./task-card";
import { NO_VIDEO_FILTER, VideosFilter, type VideoFilter, type VideoKind } from "./videos-filter";
import css from "./work.module.css";

type Kind = VideoKind;
interface RowState { kind: Kind; label: string; tone: Tone; reason?: string }

function rowState(submission: WorkSubmission, payout: WorkPayout | undefined): RowState {
  if (payout?.status === "paid") return { kind: "paid", label: "Paid", tone: "ok" };
  if (payout?.status === "settling") return { kind: "waiting", label: "Sending", tone: "progress" };
  if (payout?.status === "failed") {
    return { kind: "waiting", label: "Payment failed", tone: "bad", reason: payout.failureReason ?? "The client can send it again." };
  }
  if (submission.reviewDecision === "rejected") {
    return { kind: "rejected", label: "Rejected", tone: "bad", reason: submission.reviewNote ? `“${submission.reviewNote}”` : "The client said no." };
  }
  if (submission.verdictStatus === "rejected_fraud" || submission.verdictStatus === "rejected_injection") {
    const failed = submission.verdictChecks.find((check) => !check.passed && check.severity === "hard");
    return { kind: "rejected", label: "Rejected", tone: "bad", reason: failed ? checkLabel(failed) : "The agent blocked the video." };
  }
  return { kind: "waiting", label: "Waiting for client", tone: "attention" };
}

export function TesterWorkScreen() {
  const backend = useTesterBackend();
  const work = backend.useMyWork();
  const earnings = useEarnings();
  const now = useNow(1000);
  const { rates } = useCorridorRates();
  const empty = work?.submissions.length === 0;
  const [filter, setFilter] = useState<VideoFilter>(NO_VIDEO_FILTER);
  const videos = useMemo(() => (work?.submissions ?? []).map((submission) => ({
    submission,
    state: rowState(submission, work?.payouts.find((entry) => entry.submissionId === submission._id)),
  })), [work]);
  const counts = { all: videos.length, paid: 0, waiting: 0, rejected: 0 };
  for (const video of videos) counts[video.state.kind] += 1;
  const shown = videos.filter(({ state }) => filter.kinds.length === 0 || filter.kinds.includes(state.kind));

  return (
    <>
      <h1 className={css.h1}>Earnings</h1>
      <Totals earnings={earnings} />
      {empty && earnings ? <FirstVideo corridor={earnings.corridor} rate={rates[earnings.corridor]} /> : null}
      {work?.claims.map((claim) => (
        <p key={claim._id} className={css.hold}>
          <span>
            <strong>{claim.task.title}</strong> is yours for <span className={css.num}>{timeLeft(claim.expiresAt, now)}</span>
          </span>
          <Link href={`/app/tester/tasks/${claim.task._id}`} className={buttonClass("primary", "small")}>Continue</Link>
        </p>
      ))}
      {empty ? (earnings ? <StartHere /> : null) : (
        <section aria-labelledby="videos-title">
          <div className={css.head}>
            <h2 id="videos-title" className={css.sectionTitle}>Videos</h2>
            {work ? <VideosFilter filter={filter} onChange={setFilter} counts={counts} /> : null}
          </div>
          {!work ? (
            <div className={css.tiles} aria-busy>{[0, 1, 2, 3].map((index) => <Skeleton key={index} height={240} className={css.tileSkeleton} />)}</div>
          ) : shown.length === 0 ? (
            <p className={css.none}>
              No videos match these filters.{" "}
              <button type="button" className={css.noneClear} onClick={() => setFilter(NO_VIDEO_FILTER)}>Clear filters</button>
            </p>
          ) : (
            <ul className={css.tiles}>
              {shown.map(({ submission, state }) => (
                <Tile key={submission._id} submission={submission} state={state} work={work} />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

/**
 * One line, like the head of a statement: the week on the left, what is on the way and the all-time total on the
 * right. Local money only: that is what the tester counts in and receives.
 */
function Totals({ earnings }: { earnings: Earnings | undefined }) {
  const { rates } = useCorridorRates();
  if (!earnings) return <div className={css.totals} aria-busy><Skeleton width={280} height={60} /></div>;
  const local = (amount: number) => formatLocal(earnings.corridor, amount);
  return (
    <div className={css.totals}>
      <p className={css.week}>
        <span className={css.hero}>{local(earnings.weekLocal)}</span>
        <span className={css.label}>this week</span>
      </p>
      {earnings.pendingUsd > 0 || earnings.allTimeUsd > 0 ? (
        <dl className={css.more}>
          <div><dt>On the way</dt><dd>{local(earnings.pendingUsd * rates[earnings.corridor])}</dd></div>
          <div><dt>All time</dt><dd>{local(earnings.allTimeLocal)}</dd></div>
        </dl>
      ) : null}
    </div>
  );
}

/** Open tasks this tester can take on their attested network, best paid first. */
function useOpenForMe() {
  const backend = useTesterBackend();
  const network = useShellNetwork();
  const country = network?.status === "ok" ? network.countryCode : null;
  const tasks = backend.useOpenTasks(country ?? undefined, country);
  const matches = useTaskMatches(tasks, country);
  return useMemo(() => {
    if (!country) return [];
    return (tasks ?? []).filter((task) => !matches || matches[task._id]?.forYou)
      .sort((a, b) => b.rewardUsdt - a.rewardUsdt);
  }, [tasks, matches, country]);
}

/** Nothing sent yet: say what the open tasks would pay. */
function FirstVideo({ corridor, rate }: { corridor: Earnings["corridor"]; rate: number }) {
  const open = useOpenForMe();
  // Added up from the rounded amounts, so it matches the cards in the feed.
  const total = open.reduce((sum, task) => sum + Math.round(task.rewardUsdt * rate * 100) / 100, 0);
  return (
    <div className={css.first}>
      {open.length ? (
        <p><strong>{formatLocal(corridor, total)}</strong> in {open.length} open {open.length === 1 ? "task" : "tasks"} right now. Record your screen, get paid when the client accepts.</p>
      ) : (
        <p>No videos yet. Take a task, record your screen, and it shows up here with its payment.</p>
      )}
      <Link href="/app/tester" className={buttonClass("primary", "large")}>Find tasks</Link>
    </div>
  );
}

/** Under empty totals: the three best-paid tasks, one tap from recording. */
function StartHere() {
  const open = useOpenForMe().slice(0, 3);
  const { rates } = useCorridorRates();
  const now = useNow(30_000);
  if (!open.length) return null;
  return (
    <section className={css.section} aria-labelledby="start-title">
      <h2 id="start-title" className={css.sectionTitle}>Start with one of these</h2>
      <div className={css.start}>
        {open.map((task) => (
          <TaskCard key={task._id} task={task} rate={rates[task.corridor]} now={now}
            meta={{ taskId: task._id, kind: task.kind, estMinutes: task.estMinutes, requirements: task.requirements }}
            match={{ taskId: task._id, forYou: true }} href={`/app/tester/tasks/${task._id}`} />
        ))}
      </div>
    </section>
  );
}

/**
 * One video: its cover (the recorded screen as a sheet rising out of a dark tile), its task on one line, then what it
 * paid and where that stands. The transfer and the reason for a refusal are on the video's own page.
 */
function Tile({ submission, state, work }: { submission: WorkSubmission; state: RowState; work: MyWork }) {
  const { rates } = useCorridorRates();
  const tile = useRef<HTMLLIElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  useEffect(() => {
    const element = tile.current;
    if (!element) return;
    if (!("IntersectionObserver" in window)) {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNearViewport(true);
    }, { rootMargin: "300px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const payout = work.payouts.find((entry) => entry.submissionId === submission._id);
  const task = submission.task;
  const amount = task ? payout?.localAmount ?? task.rewardUsdt * rates[task.corridor] : null;
  // The preview carries a still for each video; live videos show their own first frame.
  const still = "screenshotUrl" in submission && typeof submission.screenshotUrl === "string" ? submission.screenshotUrl : null;
  const href = task ? `/app/tester/work/${task._id}?submission=${encodeURIComponent(submission._id)}` : null;
  // The visible part of the sheet keeps one name on both pages, so opening a video grows it out of its tile
  // and going back folds it into the same cut-off shape.
  const cover = (
    <span className={css.cover}>
      <ViewTransition name={`video-${submission._id}`} share="video-morph video-fold" default="none">
        <span className={css.sheet}>
          {still ? <img src={still} alt="" loading="lazy" /> : submission.videoUrl && nearViewport ? (
            <video src={`${submission.videoUrl}#t=0.5`} preload="metadata" muted playsInline tabIndex={-1} aria-hidden />
          ) : null}
        </span>
      </ViewTransition>
    </span>
  );

  return (
    <li ref={tile} className={cx(css.tile, state.tone === "bad" && css.tileLost)}>
      {href ? <Link href={href} tabIndex={-1} aria-hidden>{cover}</Link> : cover}
      {href ? <Link href={href} className={css.title}>{task?.title}</Link> : <span className={css.title}>Removed task</span>}
      <span className={css.line}>
        <span className={cx(css.amount, payout?.status === "paid" && css.earned, state.tone === "bad" && css.lost)}>
          {task && amount !== null ? formatLocal(task.corridor, amount) : "—"}
        </span>
        {" · "}<span className={toneClass(state.tone)}>{state.label}</span>{" · "}{shortDate(submission.createdAt)}
      </span>
    </li>
  );
}
