"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { IconCheck, IconClock, IconCopy, IconExternal, IconFail, IconOk, IconPhone, IconPin, IconSignal, IconVerified, IconWarn } from "@/components/icons";
import { marketByCode } from "@/components/model";
import { useBackend, type Submission, type TaskDetail, type TaskSummary } from "../data/backend-core";
import { hostOf, marketFor, relativeTime, timeLeft } from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { formatLocal, formatUsd } from "../data/money";
import { osLabel, useCheckReport, useClientTaskMeta, useMatchingTesters, type CheckReport, LEVELS } from "../data/product";
import { ProofList, StepTimeline, stepMarkers, type Proof } from "../ui/steps";
import { MediaError, usePlayer, VideoPlayer } from "../ui/video";
import { BackLink, Button, buttonClass, cx, Skeleton, toneClass, useAction } from "../ui/ui";
import type { Tone } from "../data/format";
import { checklistOf, reviewable, verdictOf } from "./checks-model";
import { DecisionBar, PaymentBlock, useDecision } from "./review";
import css from "./task-detail.module.css";

const NO_VIDEO_YET = ["open", "claimed", "cancelled", "expired"];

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
  return <BackLink href="/app" className={css.back}>Checks</BackLink>;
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

type ProofState = { label: string; passed: boolean | undefined };

/** The four proofs, read from the agent's checks. Missing checks show as not checked rather than passed. */
function proofsOf(submission: Submission, nonce: string | undefined): ProofState[] {
  const check = (...ids: string[]) => {
    const found = submission.verdictChecks.filter((entry) => ids.includes(entry.id));
    return found.length ? found.every((entry) => entry.passed) : undefined;
  };
  const localNetwork = check("asn_datacenter", "geo_consistency");
  return [
    { label: nonce ? `One-time code ${nonce} visible in the video` : "One-time code visible in the video", passed: check("nonce_in_frame") },
    { label: "Local mobile network, not a VPN or server", passed: localNetwork === false || check("network_unverified") ? localNetwork : undefined },
    { label: "Video not used anywhere before", passed: check("duplicate_hash") },
    { label: "One continuous take", passed: check("tampering_check", "live_video_authenticity") },
  ];
}

function videoState(detail: TaskDetail, entry: Submission) {
  if (reviewable(detail, entry)) return "Waiting for you";
  if (entry.reviewDecision === "rejected") return "You rejected it";
  if (entry.reviewDecision === "approved") {
    return detail.payout?.submissionId === entry._id && detail.payout.status === "paid" ? "Paid" : "Approved";
  }
  if (entry.verdictStatus === "rejected_fraud" || entry.verdictStatus === "rejected_injection") return "Rejected by agent";
  if (entry.verdictStatus === "pending") return "Agent is checking";
  return "Superseded";
}

const WIDE = "(min-width: 1200px)";

function subscribeWide(onChange: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Wide screens have room for a third column, so the payment and the decision move into it. */
function useWide() {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE).matches, () => false);
}

const VERDICT_ICON = { neutral: IconOk, attention: IconWarn, bad: IconFail } as const;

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
  const player = usePlayer(shown?.videoDurationSec ?? 0, shown?._id);
  const verdict = shown ? verdictOf(shown, report?.steps, steps.length) : null;
  // "Agent is checking" already says it; the decision bar says a decision is due.
  const stateShown = shown?.verdictStatus !== "pending" && !waiting;
  // Proofs only earn space when one of them didn't pass.
  const doubtful = shown && shown.verdictStatus !== "pending"
    ? proofsOf(shown, shown.claimNonce).filter((proof): proof is Proof => proof.passed !== true) : [];
  const payout = detail?.payout ?? null;
  const payoutFailed = payout?.status === "failed";
  const paymentSubmission = payout
    ? submissions.find((entry) => entry._id === payout.submissionId) ?? null
    : waitingSubmission;
  const wide = useWide();
  const payment = detail ? (
    <PaymentBlock task={task} submission={paymentSubmission} payout={detail.payout} approving={approving}
      preview={backend.mode === "preview"} rate={rates[task.corridor]} />
  ) : null;

  const decide = (
    <>
      {payoutFailed ? null : detail ? payment : <Skeleton height={96} />}
      {waitingSubmission && shown?._id === waitingSubmission._id ? (
        <DecisionBar reward={task.rewardUsdt} pending={decision.optimistic !== null} docked={wide}
          onDecide={(choice, note) => void decision.decide(choice, note)} />
      ) : null}
    </>
  );

  // No submission yet: the page is about where the check is, not about a report.
  if (detail ? submissions.length === 0 : NO_VIDEO_YET.includes(task.status)) {
    return (
      <Waiting task={task} meta={meta} now={now} state={state} steps={steps} rate={rates[task.corridor]} />
    );
  }

  return (
    <div className={css.report}>
      <Back />
      <aside className={css.media}>
        {shown ? hasVideo ? (
          <VideoPlayer key={shown._id} player={player} src={shown.videoUrl!} poster={shown.screenshotUrl}
            markers={stepMarkers(steps, report?.steps)} label={`Recording by @${shown.testerHandle}`} />
        ) : (
          <MediaError onRetry={() => window.location.reload()} />
        ) : (
          <Skeleton className={css.mediaSkeleton} height="auto" radius={12} />
        )}
      </aside>

      <div className={css.body}>
        <header className={css.head}>
          <h1 className={css.title}>{task.title}</h1>
          {verdict ? (
            <p className={cx(css.verdict, css[`verdict_${verdict.tone}`])}>
              <VerdictIcon tone={verdict.tone} />
              {verdict.text}
            </p>
          ) : null}
          {stateShown ? (
            <p className={cx(css.state, toneClass(state.tone))}>
              {state.text}{state.aside ? <span className={css.verdictAside}> {state.aside}</span> : null}
            </p>
          ) : null}
          {shown?.aiSummary ? <p className={css.summary}>{shown.aiSummary}</p> : null}
          <p className={css.facts}>
            <span>{place}</span>
            <a href={task.targetUrl} target="_blank" rel="noreferrer" className={css.site}>
              {hostOf(task.targetUrl)}<IconExternal size={13} />
            </a>
          </p>
          <CheckActions task={task} now={now} submissions={detail?.submissions} />
        </header>

        {payoutFailed && detail ? <div className={css.urgent}>{payment}</div> : null}

        <Section title="Steps">
          <StepTimeline steps={steps} results={report?.steps} time={hasVideo ? player.time : undefined}
            playing={player.playing} onSeek={hasVideo ? (seconds) => player.seek(seconds, true) : undefined} />
        </Section>

        {doubtful.length ? (
          <Section title="Proof">
            <ProofList proofs={doubtful} />
          </Section>
        ) : null}

        {shown ? <RecordedBy submission={shown} report={report} /> : null}

        {shown?.testerNotes ? <TesterNote key={shown._id} text={shown.testerNotes} /> : null}

        {shown?.reviewNote ? (
          <Section title="Your note">
            <p className={css.prose}>{shown.reviewNote}</p>
          </Section>
        ) : null}

        {detail && submissions.length > 1 ? (
          <Section title="All videos">
            <ul className={css.videos}>
              {submissions.map((entry) => (
                <li key={entry._id}>
                  <button type="button" className={cx(css.videoRow, entry._id === shown?._id && css.videoRowOn)}
                    onClick={() => setChosenId(entry._id)} aria-pressed={entry._id === shown?._id}>
                    <span>@{entry.testerHandle}</span>
                    <span className={css.videoRowState}>
                      {videoState(detail, entry)}
                      {" · "}{relativeTime(entry.createdAt, now)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        {wide ? null : decide}
      </div>

      {wide ? <aside className={css.decide} aria-label="Payment and decision">{decide}</aside> : null}
    </div>
  );
}

function VerdictIcon({ tone }: { tone: Tone }) {
  const Icon = VERDICT_ICON[tone as keyof typeof VERDICT_ICON] ?? IconOk;
  return <Icon size={22} strokeWidth={1.9} className={css.verdictIcon} />;
}

/** The summary above already says what the tester saw, so their own words wait behind one line. */
function TesterNote({ text }: { text: string }) {
  return (
    <details className={css.noteFold}>
      <summary className={css.noteSummary}>
        <span className={css.noteLabel}>Tester’s note</span>
        <span className={css.notePeek}>{text}</span>
      </summary>
      <blockquote className={css.quote}>{text}</blockquote>
    </details>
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
  const place = recording?.city ? `${recording.city}, ${country ?? ""}`.replace(/, $/, "") : country;
  const facts = [
    { label: "Phone", value: recording?.device, Icon: IconPhone },
    { label: "Network", value: submission.asnOrg, Icon: IconSignal },
    { label: "Location", value: place, Icon: IconPin },
    { label: "Local time", value: recording?.timeZone ? localTime(submission.createdAt, recording.timeZone) : undefined, Icon: IconClock },
  ].filter((fact) => fact.value);
  return (
    <Section title="Recorded by">
      <div className={css.who}>
        <span className={css.avatar} aria-hidden>{submission.testerHandle.charAt(0).toUpperCase()}</span>
        <div className={css.whoText}>
          <p className={css.whoName}>
            <strong>@{submission.testerHandle}</strong>
            {tester ? (
              <span className={cx(css.level, tester.level === "trusted" && css.levelTrusted)}>
                {tester.level === "trusted" ? <IconVerified size={16} /> : null}
                {LEVELS[tester.level].label}
              </span>
            ) : null}
          </p>
          {tester ? (
            <p className={css.whoStats}>
              {Math.round(tester.approvalRate * 100)}% approved · {tester.videosApproved} {tester.videosApproved === 1 ? "video" : "videos"}
            </p>
          ) : null}
        </div>
      </div>
      {facts.length ? (
        <dl className={css.factList}>
          {facts.map(({ label, value, Icon }) => (
            <div key={label} className={css.fact}>
              <Icon size={18} className={css.factIcon} />
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </Section>
  );
}

/**
 * A check with no recording yet: where it is on the way to a video, the actions right under it, then the brief.
 * While a tester holds it, the timer and the code they must show sit in the status.
 */
function Waiting({ task, meta, now, state, steps, rate }: {
  task: TaskBase;
  meta: ReturnType<typeof useClientTaskMeta>;
  now: number;
  state: ReturnType<typeof stateOf>;
  steps: string[];
  /** Local units per USD₮, for the tester's amount. */
  rate: number;
}) {
  const market = marketFor(task.corridor);
  const matching = useMatchingTesters(market.code, meta?.requirements ?? {});
  const claim = task.status === "claimed" && task.activeClaim?.status === "held" ? task.activeClaim : null;
  const closed = task.status === "cancelled" || task.status === "expired";
  const isPublic = task.visibility === "public";
  const needs = meta ? [
    ...(meta.requirements.os ? [osLabel(meta.requirements.os)] : []),
    ...(meta.requirements.paymentMethods ?? []),
  ] : [];

  const country = market.country;
  const headline = closed ? state.text : claim ? `A tester in ${country} is recording`
    : task.status !== "open" ? state.text : isPublic ? `Looking for a tester in ${country}` : "Waiting for someone with your link";
  const detail = closed
    ? (task.status === "expired" ? "Nobody took it in 48 hours. The reward went back to your balance." : "You cancelled it. The reward went back to your balance.")
    : claim ? <>The video must show the code <span className={css.holdCode}>{claim.nonce}</span>.</>
      : task.status !== "open" ? null
        : !isPublic ? "It is not in the public list. Only the person you send the link to can take it."
          : matching === 0 ? `No tester in ${country} fits right now. It stays in their list until someone does.` : null;
  const clock = claim ? timeLeft(claim.expiresAt, now) : task.status === "open" ? timeLeft(task.expiresAt, now) : null;

  return (
    <div className={css.waiting}>
      <Back />
      <header className={css.head}>
        <h1 className={css.title}>{task.title}</h1>
        <p className={css.facts}>
          <a href={task.targetUrl} target="_blank" rel="noreferrer" className={css.site}>
            {hostOf(task.targetUrl)}<IconExternal size={13} />
          </a>
          <span>{country}</span>
          {meta ? <span>{meta.estMinutes} min</span> : null}
          {needs.map((label) => <span key={label}>{label}</span>)}
        </p>
      </header>

      <section className={css.status} aria-label="Status">
        <p className={css.statusLine}>
          <span className={css.statusTitle}>{headline}</span>
          {clock ? <span className={css.clock}>{clock} left</span> : null}
        </p>
        {detail ? <p className={css.statusDetail}>{detail}</p> : null}
        <CheckActions task={task} now={now} lead={task.status === "open" ? <CopyLink linkSecret={task.linkSecret} /> : null} />
      </section>

      <Section title="What the tester does">
        <StepTimeline steps={steps} />
      </Section>

      {closed ? null : (
        <p className={css.money}>
          {formatUsd(task.rewardUsdt)} · ≈ {formatLocal(task.corridor, task.rewardUsdt * rate)} for the tester
        </p>
      )}
    </div>
  );
}

function CheckActions({ task, now, submissions, lead }: {
  task: TaskBase;
  now: number;
  submissions?: Submission[];
  lead?: ReactNode;
}) {
  const backend = useBackend();
  const action = useAction();
  const [confirming, setConfirming] = useState(false);
  const holdActive = task.activeClaim?.status === "held"
    && (task.activeClaim.expiresAt > now || (task.activeClaim.submissionGraceExpiresAt ?? 0) > now);
  const awaitingReview = task.status === "in_review" && submissions?.some((submission) => !submission.reviewDecision) === true;
  const canCancel = (task.status === "open" || task.status === "claimed") && !holdActive && !awaitingReview;
  const canReopen = task.status === "cancelled" || task.status === "expired";
  if (!canCancel && !canReopen && !holdActive) return null;

  return (
    <div className={css.actions}>
      {lead}
      {canReopen ? (
        <Button variant="primary" disabled={action.pending} onClick={() => void action.run(() => backend.reopenTask(task._id))}>
          Reopen for 48 h
        </Button>
      ) : null}
      {holdActive ? (
        <p className={css.statusDetail}>A tester is working on this check. You can cancel after the hold ends.</p>
      ) : canCancel ? (confirming ? (
        <>
          <Button variant="danger" disabled={action.pending}
            onClick={() => void action.run(async () => { await backend.cancelTask(task._id); setConfirming(false); })}>
            Yes, cancel
          </Button>
          <Button variant="quiet" onClick={() => setConfirming(false)}>Keep it</Button>
        </>
      ) : <Button variant="quiet" className={css.cancel} onClick={() => setConfirming(true)}>Cancel check</Button>) : null}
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
      <Back />
      <aside className={css.media}><Skeleton className={css.mediaSkeleton} height="auto" radius={12} /></aside>
      <div className={css.body}>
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
