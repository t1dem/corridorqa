"use client";

import { useEffect, useState } from "react";
import { IconCopy, IconExternal } from "@/components/icons";
import { hostOf, timeLeft } from "../../data/format";
import { useTesterBackend, type TesterTask } from "../../data/tester-backend";
import { buttonClass, cx, useAction } from "../../ui/ui";
import css from "./flow.module.css";
import { stepsOf, type HeldClaim } from "./shared";

/**
 * Step 2: the code is what a tester looks back at mid-recording, so it is the biggest type on the page, with the
 * time left under it. One main button opens the site; the video goes in on the next screen.
 */
export function RecordStep({ task, claim, now, onUpload, onRelease, linkSecret, claimAccessToken }: {
  task: TesterTask;
  claim: HeldClaim;
  now: number;
  onUpload(): void;
  onRelease(release: () => Promise<void>): Promise<void>;
  linkSecret?: string;
  claimAccessToken?: string;
}) {
  const backend = useTesterBackend();
  const action = useAction();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [confirming, setConfirming] = useState(false);
  const left = claim.expiresAt - now;
  const low = left < 3 * 60_000;

  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  async function copyCode() {
    if (!navigator.clipboard?.writeText) {
      setCopyState("failed");
      return;
    }
    try {
      await navigator.clipboard.writeText(claim.nonce);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <div className={css.screen}>
      <h1 className={css.srOnly}>Record your screen: {task.title}</h1>

      <div className={css.big}>
        <span className={css.codeLine}>
          <span className={css.code}>{claim.nonce}</span>
          <button type="button" className={buttonClass("secondary", "small", css.copy)} onClick={() => void copyCode()}>
            <IconCopy size={15} /> {copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy"}
          </button>
        </span>
        <span className={cx(css.timer, low && css.timerLow)} role="timer" aria-live="off">{timeLeft(claim.expiresAt, now)} left</span>
      </div>

      <section className={css.block}>
        <h2 className={css.blockTitle}>Record your screen</h2>
        <ol className={css.steps}>
          <li>Start screen recording on your phone</li>
          <li>Open {hostOf(task.targetUrl)} and type the code into any field</li>
          {stepsOf(task).map((line, index) => <li key={index}>{line}</li>)}
        </ol>
      </section>

      <div className={cx(css.action, css.sticky)}>
        <a className={buttonClass("primary", "large", css.primary)} href={task.targetUrl} target="_blank" rel="noreferrer">
          Open {hostOf(task.targetUrl)} <IconExternal size={16} />
        </a>
        <button type="button" className={buttonClass("secondary", "large", css.primary)} onClick={onUpload}>
          I have the video
        </button>
      </div>
      <div className={css.release}>
        {confirming ? (
          <>
            <span>Give the task back? Someone else can take it.</span>
            <button type="button" className={buttonClass("danger", "small")} disabled={action.pending}
              onClick={() => void action.run(() => onRelease(() =>
                backend.releaseClaim({ claimId: claim._id, linkSecret, claimAccessToken })))}>
              {action.pending ? "Giving back…" : "Give it back"}
            </button>
            <button type="button" className={buttonClass("quiet", "small")} onClick={() => setConfirming(false)}>Keep it</button>
          </>
        ) : (
          <button type="button" className={buttonClass("quiet", "small")} onClick={() => setConfirming(true)}>
            Can’t do it? Give it back
          </button>
        )}
        {action.error ? <p className={css.error} role="alert">{action.error}</p> : null}
      </div>
    </div>
  );
}
