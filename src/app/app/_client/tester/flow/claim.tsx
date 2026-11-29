"use client";

import { useEffect, useState } from "react";
import { IconCopy, IconExternal } from "@/components/icons";
import { hostOf, timeLeft } from "../../data/format";
import { useTesterBackend, type TesterTask } from "../../data/tester-backend";
import { buttonClass, cx, useAction } from "../../ui/ui";
import css from "./flow.module.css";
import { Steps } from "./overview";
import { CLAIM_MS, type HeldClaim } from "./shared";

/**
 * Step 2: the timer and the code are the two things a tester looks back at mid-recording, so they are the
 * biggest type on the page. One main button opens the site; the video goes in on the next screen.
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
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const left = claim.expiresAt - now;
  const low = left < 3 * 60_000;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <div className={css.screen}>
      <h1 className={css.srOnly}>Record your screen: {task.title}</h1>

      <div className={css.bigPair}>
        <div className={css.big}>
          <span className={cx(css.timer, low && css.timerLow)} role="timer" aria-live="off">{timeLeft(claim.expiresAt, now)}</span>
          <span className={css.bigLabel}>left to send the video</span>
          <span className={css.timeTrack} aria-hidden>
            <span style={{ transform: `scaleX(${Math.min(1, Math.max(0, left / CLAIM_MS))})` }} />
          </span>
        </div>
        <div className={css.big}>
          <span className={css.codeLine}>
            <span className={css.code}>{claim.nonce}</span>
            <button type="button" className={buttonClass("secondary", "small", css.copy)}
              onClick={() => void navigator.clipboard.writeText(claim.nonce).then(() => setCopied(true))}>
              <IconCopy size={15} /> {copied ? "Copied" : "Copy"}
            </button>
          </span>
          <span className={css.bigLabel}>your code: type it on the site so it shows in the video</span>
        </div>
      </div>

      <section className={css.block}>
        <h2 className={css.blockTitle}>Record it like this</h2>
        <ol className={css.how}>
          <li>Start your phone’s screen recording.</li>
          <li>Open {hostOf(task.targetUrl)} and type the code in any search box or field.</li>
          <li>Do the steps, then stop the recording.</li>
        </ol>
      </section>

      <section className={css.block}>
        <h2 className={css.blockTitle}>Steps</h2>
        <Steps task={task} />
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
