"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { IconCheck, IconCopy, IconExternal } from "@/components/icons";
import { marketByCode } from "@/components/model";
import { useBackend, type Submission, type TaskDetail, type TaskSummary } from "../data/backend";
import { hostOf, marketFor, relativeTime, timeLeft } from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { formatUsd } from "../data/money";
import { useCheckReport, useClientTaskMeta, type CheckReport, LEVELS } from "../data/product";
import { TaskCard } from "../tester/task-card";
import { ProofList, StepTimeline, stepMarkers, type Proof } from "../ui/steps";
import { usePlayer, VideoPlayer } from "../ui/video";
import { Button, buttonClass, cx, Skeleton, StateLine, useAction } from "../ui/ui";
import type { Tone } from "../data/format";
import { checklistOf, reviewable, verdictOf } from "./checks-model";
import { DecisionBar, PaymentBlock, useDecision } from "./review";
import css from "./task-detail.module.css";

const CLAIM_MS = 20 * 60 * 1000;

/** The fields a list summary and the full detail share, so the report can paint from the list before detail lands. */
type TaskBase = Omit<TaskDetail, "submissions" | "payout">;

export function TaskDetailScreen({ taskId }: { taskId: string }) {
  const backend = useBackend();
  const detail = backend.useTask(taskId);
  // Already loaded by the shell: the page paints title, state and facts in the same frame as the click.
  const summary: TaskSummary | undefined = backend.useTasks()?.find((task) => task._id === taskId);

  if (detail === null) {
    return (
      <div className={css.missing}>
        <h1 className={css.title}>Check not found</h1>
        <p>It may have been removed, or the link is wrong.</p>
        <Link href="/app" className={buttonClass()}>Back to checks</Link>
      </div>
    );
  }
  const base: TaskBase | undefined = detail ?? summary;
  if (!base) return <ReportSkeleton />;
  return <Report key={base._id} task={base} detail={detail} />;
}

function Back() {
  return <Link href="/app" className={css.back}><span aria-hidden>←</span> Checks</Link>;
}

function stateOf(task: TaskBase, submission: Submission | null, waiting: boolean, payout: TaskDetail["payout"] | undefined, now: number):
  { text: string; tone: Tone; aside?: string } {
  if (payout?.status === "failed") return { text: "Payment failed", tone: "bad" };
  if (waiting) return { text: "Needs your decision", tone: "attention" };
  if (payout?.status === "settling") return { text: "Paying the tester", tone: "progress" };
  const country = marketFor(task.corridor).country;
  switch (task.status) {
    case "open": return {
      text: task.visibility === "public" ? `Looking for a tester in ${country}` : "Waiting for someone with your link",
      tone: "neutral", aside: `${timeLeft(task.expiresAt, now)} left`,
    };
    case "claimed": return {
      text: `A tester in ${country} is recording`, tone: "progress",
      aside: task.activeClaim ? `${timeLeft(task.activeClaim.expiresAt, now)} left` : undefined,
    };
    case "in_review": return { text: submission?.verdictStatus === "pending" ? "The agent is checking the video" : "In review", tone: "progress" };
    case "paid": return { text: "Paid", tone: "ok", aside: payout ? relativeTime(payout.updatedAt, now) : undefined };
    case "cancelled": return { text: "Cancelled", tone: "muted", aside: relativeTime(task.updatedAt, now) };
    case "expired": return { text: "Expired, nobody took it", tone: "muted", aside: relativeTime(task.updatedAt, now) };
  }
}

/** The four proofs, read from the agent's checks. Missing checks show as not checked rather than passed. */
function proofsOf(submission: Submission, nonce: string | undefined): Proof[] {
  const check = (...ids: string[]) => {
    const found = submission.verdictChecks.filter((entry) => ids.includes(entry.id));
    return found.length ? found.every((entry) => entry.passed) : undefined;
  };
  return [
    { label: nonce ? `One-time code ${nonce} visible in the video` : "One-time code visible in the video", passed: check("nonce_in_frame") },
    { label: "Local mobile network, not a VPN or server", passed: check("asn_datacenter", "geo_consistency") },
    { label: "Video not used anywhere before", passed: check("duplicate_hash") },
    { label: "One continuous take", passed: check("tampering_check", "live_video_authenticity") },
  ];
}

function localTime(timestamp: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone }).format(timestamp);
}

function Report({ task, detail }: { task: TaskBase; detail: TaskDetail | undefined }) {
  const backend = useBackend();
  const now = useNow(1000);
  const { rates } = useCorridorRates();
  const meta = useClientTaskMeta(task._id);
  const submissions = detail?.submissions ?? [];
  const waitingSubmission = detail ? submissions.find((entry) => reviewable(detail, entry)) ?? null : null;
  const [chosenId, setChosenId] = useState<string | null>(null);
  const shown = submissions.find((entry) => entry._id === chosenId) ?? waitingSubmission ?? submissions[0] ?? null;
  const report = useCheckReport(shown?._id);
  const decision = useDecision(waitingSubmission?._id ?? ("" as Submission["_id"]));
  const approving = decision.optimistic === "approve";
  const waiting = Boolean(waitingSubmission) && decision.optimistic === null;
  const steps = checklistOf(task);
  const market = marketFor(task.corridor);
  const state = stateOf(task, shown, waiting, detail?.payout, now);
  const place = report?.recording.city ? `${report.recording.city}, ${market.country}` : market.country;
  const hasVideo = Boolean(shown?.videoUrl);
  const player = usePlayer(shown?.videoDurationSec ?? 0);
  const verdict = shown ? verdictOf(shown, report?.steps, steps.length) : null;

  return (
    <div className={css.report}>
      <aside className={css.media}>
        {detail === undefined ? (
          <Skeleton className={css.mediaSkeleton} height="auto" radius={12} />
        ) : hasVideo && shown ? (
          <VideoPlayer key={shown._id} player={player} src={shown.videoUrl!} poster={shown.screenshotUrl}
            markers={stepMarkers(steps, report?.steps)} label={`Recording by @${shown.testerHandle}`} className={css.player} />
        ) : (
          <NextPanel task={task} meta={meta} rate={rates[task.corridor]} now={now} />
        )}
      </aside>

      <div className={css.body}>
        <Back />
        <header className={css.head}>
          <StateLine tone={state.tone} aside={state.aside}>{state.text}</StateLine>
          <h1 className={css.title}>{task.title}</h1>
          <p className={css.facts}>
            <span>{place}</span>
            <a href={task.targetUrl} target="_blank" rel="noreferrer" className={css.site}>
              {hostOf(task.targetUrl)}<IconExternal size={13} />
            </a>
            <span className={css.num}>{formatUsd(task.rewardUsdt)}</span>
            <span>created {relativeTime(task.createdAt, now)}</span>
          </p>
          {verdict ? <p className={cx(css.verdict, css[`verdict_${verdict.tone}`])}>{verdict.text}</p> : null}
        </header>

        <Section title="Steps">
          <StepTimeline steps={steps} results={report?.steps} time={hasVideo ? player.time : undefined}
            playing={player.playing} onSeek={hasVideo ? (seconds) => player.seek(seconds, true) : undefined} />
        </Section>

        {shown && shown.verdictStatus !== "pending" ? (
          <Section title="Proof">
            <ProofList proofs={proofsOf(shown, task.activeClaim?.nonce)} />
          </Section>
        ) : null}

        {shown ? <RecordedBy submission={shown} report={report} /> : null}

        {shown?.aiSummary ? (
          <Section title="Agent summary">
            <p className={css.prose}>{shown.aiSummary}</p>
          </Section>
        ) : null}

        {shown?.testerNotes ? (
          <Section title="Tester’s note">
            <blockquote className={css.quote}>{shown.testerNotes}</blockquote>
          </Section>
        ) : null}

        {shown?.reviewNote ? (
          <Section title="Your note">
            <p className={css.prose}>{shown.reviewNote}</p>
          </Section>
        ) : null}

        {submissions.length > 1 ? (
          <Section title="All videos">
            <ul className={css.videos}>
              {submissions.map((entry) => (
                <li key={entry._id}>
                  <button type="button" className={cx(css.videoRow, entry._id === shown?._id && css.videoRowOn)}
                    onClick={() => setChosenId(entry._id)} aria-pressed={entry._id === shown?._id}>
                    <span>@{entry.testerHandle}</span>
                    <span className={css.videoRowState}>
                      {entry.reviewDecision === "rejected" ? "You rejected it" : entry.reviewDecision === "approved" ? "You approved it" : "Waiting"}
                      {" · "}{relativeTime(entry.createdAt, now)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        {detail ? (
          <PaymentBlock task={task} submission={shown} payout={detail.payout} approving={approving}
            preview={backend.mode === "preview"} rate={rates[task.corridor]} />
        ) : <Skeleton height={96} />}

        {waiting && waitingSubmission ? (
          <DecisionBar reward={task.rewardUsdt} onDecide={(choice, note) => void decision.decide(choice, note)} />
        ) : null}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={css.section}>
      <h2 className={css.sectionTitle}>{title}</h2>
      {children}
    </section>
  );
}

function RecordedBy({ submission, report }: { submission: Submission; report: CheckReport | undefined }) {
  const country = marketByCode(submission.countryCode)?.country;
  const tester = report?.tester;
  const recording = report?.recording;
  return (
    <Section title="Recorded by">
      <p className={css.who}>
        <strong>@{submission.testerHandle}</strong>
        {tester ? <span>{LEVELS[tester.level].label} · {Math.round(tester.approvalRate * 100)}% approved · {tester.videosApproved} videos</span> : null}
      </p>
      <p className={css.whoFacts}>
        {[
          recording?.device,
          submission.asnOrg ? <span key="asn" className={css.mono}>{submission.asnOrg}</span> : null,
          recording?.city ? `${recording.city}, ${country ?? ""}`.replace(/, $/, "") : country,
          recording?.timeZone ? `${localTime(submission.createdAt, recording.timeZone)} local time` : null,
        ].filter(Boolean).map((part, index) => <span key={index}>{part}</span>)}
      </p>
    </Section>
  );
}

/**
 * Left column of a check with no video yet: the task exactly as testers see it in their list, and what happens
 * next. While a tester holds it, their timer and the code they must show are the biggest things here.
 */
function NextPanel({ task, meta, rate, now }: {
  task: TaskBase;
  meta: ReturnType<typeof useClientTaskMeta>;
  rate: number;
  now: number;
}) {
  const country = marketFor(task.corridor).country;
  const claim = task.status === "claimed" && task.activeClaim?.status === "held" ? task.activeClaim : null;
  const closed = task.status === "cancelled" || task.status === "expired";
  const stage = claim ? 1 : task.status === "open" ? 0 : -1;
  const next = [
    task.visibility === "public" ? `A tester in ${country} takes it and gets 20 minutes.` : "Someone opens your link and gets 20 minutes.",
    "They record the steps on their phone, with a one-time code on screen.",
    "The agent checks the video. You watch it here and decide.",
  ];

  return (
    <div className={css.next}>
      {claim ? (
        <div className={css.hold}>
          <span className={css.holdTime}>{timeLeft(claim.expiresAt, now)}</span>
          <span className={css.holdLabel}>left to record</span>
          <span className={css.holdCode}>{claim.nonce}</span>
          <span className={css.holdLabel}>code that must be on screen</span>
          <span className={css.meter} aria-hidden>
            <span style={{ transform: `scaleX(${Math.min(1, Math.max(0, (now - claim.createdAt) / CLAIM_MS))})` }} />
          </span>
        </div>
      ) : (
        <div className={css.seen}>
          <h2 className={css.nextTitle}>{closed ? "Testers saw it like this" : "Testers see it like this"}</h2>
          <TaskCard task={task} rate={rate} now={now} meta={meta} />
        </div>
      )}

      {closed ? (
        <p className={css.closed}>
          {task.status === "expired" ? "Nobody took it in 48 hours. The reward went back to your balance." : "You cancelled it. The reward went back to your balance."}
        </p>
      ) : (
        <div>
          <h2 className={css.nextTitle}>What happens next</h2>
          <ol className={css.nextSteps}>
            {next.map((line, index) => (
              <li key={index} className={cx(index === stage && css.nextNow, index < stage && css.nextDone)}>{line}</li>
            ))}
          </ol>
        </div>
      )}

      <CheckActions task={task} />
    </div>
  );
}

function CheckActions({ task }: { task: TaskBase }) {
  const backend = useBackend();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  const canCancel = task.status === "open" || task.status === "claimed";
  const canReopen = task.status === "cancelled" || task.status === "expired";

  return (
    <div className={css.actions}>
      {canReopen ? (
        <Button variant="primary" disabled={action.pending} onClick={() => void action.run(() => backend.reopenTask(task._id))}>
          Reopen for 48 h
        </Button>
      ) : null}
      {canCancel ? <CopyLink linkSecret={task.linkSecret} /> : null}
      {canCancel ? (confirming ? (
        <>
          <Button variant="danger" disabled={action.pending}
            onClick={() => void action.run(async () => { await backend.cancelTask(task._id); setConfirming(false); })}>
            Yes, cancel
          </Button>
          <Button variant="quiet" onClick={() => setConfirming(false)}>Keep it</Button>
        </>
      ) : <Button variant="quiet" onClick={() => setConfirming(true)}>Cancel check</Button>) : null}
      {action.error ? <p className={css.actionError} role="alert">{action.error}</p> : null}
    </div>
  );
}

function CopyLink({ linkSecret }: { linkSecret: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button onClick={() => void navigator.clipboard.writeText(`${window.location.origin}/t/${linkSecret}`).then(() => setCopied(true))}>
      {copied ? <IconCheck size={16} strokeWidth={2.2} /> : <IconCopy size={16} />}
      {copied ? "Copied" : "Copy tester link"}
    </Button>
  );
}

/** First load straight onto a report URL: the same two columns, blank. */
function ReportSkeleton() {
  return (
    <div className={css.report} aria-busy>
      <aside className={css.media}><Skeleton className={css.mediaSkeleton} height="auto" radius={12} /></aside>
      <div className={css.body}>
        <Back />
        <div className={css.head}>
          <Skeleton width={180} height={22} />
          <Skeleton width="70%" height={30} />
          <Skeleton width="55%" height={20} />
        </div>
        <div className={css.section}>
          <Skeleton width={60} height={20} />
          {[0, 1, 2, 3].map((index) => <Skeleton key={index} height={44} />)}
        </div>
      </div>
    </div>
  );
}
