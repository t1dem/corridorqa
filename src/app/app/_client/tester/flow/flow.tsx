"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNow } from "../../data/live-data";
import type { ClaimAccess, ClaimResult, TesterTask } from "../../data/tester-backend";
import { cx, Skeleton } from "../../ui/ui";
import { RecordStep } from "./claim";
import css from "./flow.module.css";
import { ReviewStep } from "./overview";
import { ResultStep } from "./result";
import { useServerOffset, type HeldClaim, type LastRun, type TaskAccess } from "./shared";
import { UploadStep } from "./upload";

type UploadProgress = {
  claimId: HeldClaim["_id"];
  preparing?: boolean;
  completionExpiresAt?: number;
};

function heldClaim(task: TesterTask, now: number, upload: UploadProgress | null): HeldClaim | null {
  const claim = task.activeClaim;
  if (!claim || !("nonce" in claim) || claim.status !== "held") return null;
  const current = upload?.claimId === claim._id ? upload : null;
  const submissionGraceExpiresAt = claim.submissionGraceExpiresAt ?? current?.completionExpiresAt;
  // Keep the file mounted while the small reservation request races the last tick of the hold.
  const sending = current && (submissionGraceExpiresAt === undefined ? current.preparing : submissionGraceExpiresAt > now);
  if (claim.expiresAt <= now && !sending) return null;
  return { _id: claim._id, nonce: claim.nonce, expiresAt: claim.expiresAt, status: "held", submissionGraceExpiresAt };
}

/** Why a task can't be taken right now, in one sentence. Null means it can. */
export function unavailableReason(task: TesterTask, now: number) {
  if (task.ownerPaused) return "The client paused payments, so nobody can take it right now.";
  if (task.status === "cancelled") return "The client cancelled this task.";
  if (task.status === "paid") return "This task is done and paid.";
  if (task.status === "expired" || task.expiresAt <= now) return "This task has expired.";
  if (task.status === "in_review") return "Someone already sent a video. The client is looking at it.";
  if (task.status === "claimed") return "Someone else is recording it. If no video comes in 20 minutes, it opens again.";
  return null;
}

const STEP_LABEL = ["Review", "Record", "Upload", "Result"] as const;

/**
 * One screen per step, one main button per screen: Review → Record → Upload → Result.
 * Result is where the steps end, so it drops the progress line and takes a wider page for the video.
 * The step comes from the data (a hold means Record, a sent video means Result); Upload is Record's second half,
 * so it is local state that resets with each hold.
 */
export function TesterFlow({ task, access, claimAccess, onClaimed, back }: {
  task: TesterTask;
  access: TaskAccess;
  /** Guest claim saved for this link, with its access token. */
  claimAccess?: ClaimAccess;
  onClaimed?(result: ClaimResult): void;
  back?: ReactNode;
}) {
  // Holds and countdowns compare against server-written expiry times, so they run on the server clock.
  const now = useNow(1000) + useServerOffset(task.serverNow);
  const [upload, setUpload] = useState<UploadProgress | null>(null);
  const claim = heldClaim(task, now, upload);
  const uploading = claim !== null && upload?.claimId === claim._id;
  const [lastRun, setLastRun] = useState<LastRun | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const previousClaim = useRef<HeldClaim | null>(null);
  const released = useRef(false);

  // A hold that disappears without a video and without a tap on "Give it back" ran out of time.
  useEffect(() => {
    const before = previousClaim.current;
    if (before && !claim && !released.current && task.submission?.claimId !== before._id) setTimedOut(true);
    if (claim) setTimedOut(false);
    if (!claim) {
      released.current = false;
      setUpload(null);
    }
    previousClaim.current = claim;
  }, [claim, task.submission?.claimId]);

  const step = claim ? (uploading ? 3 : 2) : task.submission ? 4 : 1;
  const linkSecret = access.kind === "link" ? access.linkSecret : undefined;
  const token = claim && claimAccess?.claimId === claim._id ? claimAccess.claimAccessToken : undefined;

  return (
    <div className={cx(css.flow, step === 4 && css.flowResult)}>
      {back}
      {step === 4 ? null : <Progress step={step} />}
      {claim && uploading ? (
        <UploadStep key={claim._id} task={task} claim={claim} now={now} linkSecret={linkSecret} claimAccessToken={token}
          onReservation={(preparing, completionExpiresAt) => setUpload((current) => current?.claimId === claim._id
            ? { ...current, preparing, completionExpiresAt: completionExpiresAt ?? current.completionExpiresAt }
            : current)}
          onBack={() => setUpload(null)} onDone={(run) => {
            setLastRun(run);
            setUpload((current) => current?.claimId === claim._id ? null : current);
          }} />
      ) : claim ? (
        <RecordStep task={task} claim={claim} now={now} linkSecret={linkSecret} claimAccessToken={token}
          onUpload={() => setUpload({ claimId: claim._id })} onRelease={async (release) => {
            released.current = true;
            await release();
          }} />
      ) : task.submission ? (
        <ResultStep task={task} lastRun={lastRun?.outcome.submissionId === task.submission._id ? lastRun : null}
          access={access} onClaimed={onClaimed} />
      ) : (
        <ReviewStep task={task} now={now} access={access} onClaimed={onClaimed} timedOut={timedOut} />
      )}
    </div>
  );
}

/** A thin line and "Step 2 of 4": the stepper without four labels eating the top of a phone. */
function Progress({ step }: { step: number }) {
  return (
    <div className={css.progress}>
      <span className={css.progressText}>Step {step} of 4 · {STEP_LABEL[step - 1]}</span>
      <span className={css.progressTrack} role="progressbar" aria-label="Progress" aria-valuemin={1} aria-valuemax={4}
        aria-valuenow={step} aria-valuetext={`Step ${step} of 4, ${STEP_LABEL[step - 1]}`}>
        <span style={{ transform: `scaleX(${step / 4})` }} />
      </span>
    </div>
  );
}

/** First load straight onto a task: the Review screen's shape, blank. */
export function FlowSkeleton({ back }: { back?: ReactNode }) {
  return (
    <div className={css.flow} aria-busy>
      {back}
      <div className={css.progress}><Skeleton width={140} height={18} /><Skeleton height={2} /></div>
      <div className={css.screen}>
        <div className={css.head}>
          <Skeleton width={160} height={44} />
          <Skeleton width="80%" height={30} />
          <Skeleton width="60%" height={20} />
        </div>
        <Skeleton height={120} />
      </div>
    </div>
  );
}
