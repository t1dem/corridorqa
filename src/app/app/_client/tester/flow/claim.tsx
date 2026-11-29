"use client";

import { useEffect, useState } from "react";
import { IconCopy } from "@/components/icons";
import { hostOf, timeLeft } from "../../data/format";
import { useTesterBackend, type TesterTask } from "../../data/tester-backend";
import { cx, s, useAction } from "../../ui/ui";
import css from "./flow.module.css";
import { CLAIM_MS, type HeldClaim } from "./shared";

export function ClaimCard({ task, claim, now, onRelease, linkSecret, claimAccessToken }: {
  task: TesterTask;
  claim: HeldClaim;
  now: number;
  onRelease(release: () => Promise<void>): Promise<void>;
  linkSecret?: string;
  claimAccessToken?: string;
}) {
  const backend = useTesterBackend();
  const action = useAction();
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const left = claim.expiresAt - now;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <section className={s.claim} aria-label="Your hold">
      <div className={s.claimTop}>
        <h2 className={s.h2}>The task is yours</h2>
        <span className={cx(s.claimTimeBig, left < 3 * 60_000 && s.tone_bad)} role="timer" aria-live="off">
          {timeLeft(claim.expiresAt, now)}
        </span>
      </div>
      <div className={s.meter} aria-hidden>
        <div className={s.meterFill} style={{ width: `${Math.min(100, Math.max(0, (left / CLAIM_MS) * 100))}%` }} />
      </div>

      <div className={css.codeBox}>
        <div className={s.small}>Your one-time code</div>
        <div className={s.codeRow}>
          <span className={s.codeBig}>{claim.nonce}</span>
          <button type="button" className={cx(s.btn, s.btnSmall)}
            onClick={() => void navigator.clipboard.writeText(claim.nonce).then(() => setCopied(true))}>
            <IconCopy size={16} /> {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>

      <ol className={css.howList}>
        <li>Start a screen recording on your phone.</li>
        <li>
          Open <a href={task.targetUrl} target="_blank" rel="noreferrer" className={s.textLink}>{hostOf(task.targetUrl)}</a>.
        </li>
        <li>Type the code somewhere on the site (a search box or a form field) so it shows in the video.</li>
        <li>Go through the checklist, then stop the recording.</li>
        <li>Upload the video below before the timer ends.</li>
      </ol>

      <div className={s.formActions}>
        {confirming ? (
          <>
            <button type="button" className={cx(s.btn, s.btnDanger, s.btnSmall)} disabled={action.pending}
              onClick={() => void action.run(() => onRelease(() =>
                backend.releaseClaim({ claimId: claim._id, linkSecret, claimAccessToken })))}>
              Yes, release it
            </button>
            <button type="button" className={cx(s.btn, s.btnQuiet, s.btnSmall)} onClick={() => setConfirming(false)}>
              Keep the task
            </button>
          </>
        ) : (
          <button type="button" className={cx(s.btn, s.btnSmall)} onClick={() => setConfirming(true)}>
            Release task
          </button>
        )}
      </div>
      {action.error ? <div className={s.formError} role="alert">{action.error}</div> : null}
    </section>
  );
}

/* ---------- Upload ---------- */

export interface PickedVideo { file: File; url: string; duration: number; sample: boolean }
