"use client";

import { useEffect, useRef, useState } from "react";
import { IconExternal, IconOk } from "@/components/icons";
import { hostOf, marketFor } from "../../data/format";
import { useNow } from "../../data/live-data";
import type { ClaimAccess, ClaimResult, TesterTask } from "../../data/tester-backend";
import { cx, s } from "../../ui/ui";
import css from "./flow.module.css";
import { ClaimCard } from "./claim";
import { ChecklistCard, OverviewCard, RewardCard } from "./overview";
import { ResultCard } from "./result";
import type { HeldClaim, LastRun, TaskAccess } from "./shared";
import { UploadCard } from "./upload";

function heldClaim(task: TesterTask, now: number): HeldClaim | null {
  const claim = task.activeClaim;
  if (!claim || !("nonce" in claim) || claim.status !== "held" || claim.expiresAt <= now) return null;
  return { _id: claim._id, nonce: claim.nonce, expiresAt: claim.expiresAt, status: "held" };
}

/** Why a task can't be claimed right now, in words a tester understands. Null means it can. */
export function unavailableReason(task: TesterTask, now: number) {
  if (task.ownerPaused) return "The client has paused payments, so this task can’t be taken right now. Check back later.";
  if (task.status === "cancelled") return "The client cancelled this task.";
  if (task.status === "paid") return "This task is done and already paid.";
  if (task.status === "expired" || task.expiresAt <= now) return "This task has expired.";
  if (task.status === "in_review") return "Another tester already sent a video. It’s waiting for the client’s review.";
  if (task.status === "claimed") {
    return "Another tester is working on this task. If they don’t send a video within 20 minutes, it opens again.";
  }
  return null;
}

export function TesterFlow({ task, access, claimAccess, onClaimed }: {
  task: TesterTask;
  access: TaskAccess;
  /** Guest claim saved for this link, with its access token. */
  claimAccess?: ClaimAccess;
  onClaimed?(result: ClaimResult): void;
}) {
  const now = useNow(1000);
  const claim = heldClaim(task, now);
  const [picked, setPicked] = useState(false);
  const [lastRun, setLastRun] = useState<LastRun | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const previousClaim = useRef<HeldClaim | null>(null);
  const released = useRef(false);

  // A hold that disappears without a video and without a tap on Release ran out of time.
  useEffect(() => {
    const before = previousClaim.current;
    if (before && !claim && !released.current && task.submission?.claimId !== before._id) setTimedOut(true);
    if (claim) setTimedOut(false);
    if (!claim) released.current = false;
    previousClaim.current = claim;
  }, [claim, task.submission?.claimId]);

  const step = claim ? (picked ? 3 : 2) : task.submission ? 4 : 1;
  const market = marketFor(task.corridor);
  const linkSecret = access.kind === "link" ? access.linkSecret : undefined;
  const token = claim && claimAccess?.claimId === claim._id ? claimAccess.claimAccessToken : undefined;

  return (
    <div className={css.flow}>
      <Stepper step={step} />
      <div className={css.flowHead}>
        <h1 className={s.h1}>{task.title}</h1>
        <div className={s.detailMeta}>
          <a href={task.targetUrl} target="_blank" rel="noreferrer" className={s.extLink}>
            {hostOf(task.targetUrl)} <IconExternal size={14} />
          </a>
          <span>{market.country}, paid in {task.corridor}</span>
        </div>
      </div>

      {/* While a hold runs, the timer and upload come first on phones; the reward stays first before that. */}
      <div className={cx(css.flowGrid, step > 1 && css.flowGridWorking)}>
        <aside className={css.flowAside}>
          <RewardCard task={task} now={now} />
          <ChecklistCard task={task} />
        </aside>

        <div className={css.flowMain}>
          {claim ? (
            <>
              <ClaimCard task={task} claim={claim} now={now} onRelease={async (release) => {
                released.current = true;
                await release();
              }} linkSecret={linkSecret} claimAccessToken={token} />
              <UploadCard task={task} claim={claim} linkSecret={linkSecret} claimAccessToken={token}
                onPicked={setPicked} onDone={(run) => { setLastRun(run); setPicked(false); }} />
            </>
          ) : task.submission ? (
            <ResultCard task={task} lastRun={lastRun} access={access} onClaimed={onClaimed} />
          ) : (
            <OverviewCard task={task} now={now} access={access} onClaimed={onClaimed} timedOut={timedOut} />
          )}
        </div>
      </div>
    </div>
  );
}

const STEPS = ["Review", "Record", "Upload", "Result"] as const;

function Stepper({ step }: { step: number }) {
  return (
    <ol className={css.stepper} aria-label="Progress">
      {STEPS.map((label, index) => {
        const n = index + 1;
        return (
          <li key={label} className={cx(css.stepItem, n === step && css.stepCurrent, n < step && css.stepDone)}
            aria-current={n === step ? "step" : undefined}>
            <span className={css.stepDot}>{n < step ? <IconOk size={14} /> : n}</span>
            <span className={css.stepLabel}>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
