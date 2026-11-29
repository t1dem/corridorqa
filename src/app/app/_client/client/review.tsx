"use client";

import { useState } from "react";
import { IconFail, IconOk, IconWarn } from "@/components/icons";
import { useBackend, type Submission, type TaskDetail } from "../data/backend";
import { usd, VERDICT_TONE, verdictLabel } from "../data/format";
import { cx, s, toneClass, useAction } from "../ui/ui";
import css from "./review.module.css";

/** A video waiting for the owner's approve/reject. Only one can wait at a time. */
export function reviewable(task: TaskDetail, submission: Submission) {
  return task.status === "in_review" && !task.payout && !submission.reviewDecision
    && (submission.verdictStatus === "approved" || submission.verdictStatus === "needs_review");
}

/** The agent's verdict as one coloured line with its glyph. */
export function Verdict({ submission }: { submission: Submission }) {
  const tone = VERDICT_TONE[submission.verdictStatus];
  const Icon = tone === "ok" ? IconOk : tone === "bad" ? IconFail : IconWarn;
  return (
    <span className={cx(css.verdict, toneClass(tone))}>
      <Icon size={16} />
      {verdictLabel(submission.verdictStatus, submission.verdictChecks)}
    </span>
  );
}

/**
 * Approve & pay / Reject, with an optional note that only opens when asked for.
 * Used on the home inbox and on the task page, so the decision looks and works the same in both places.
 */
export function ReviewActions({ submission, reward, local, size }: {
  submission: Submission;
  reward: number;
  local: string;
  size?: "large";
}) {
  const backend = useBackend();
  const action = useAction();
  const [note, setNote] = useState<string | null>(null);
  const review = (decision: "approve" | "reject") => void action.run(() =>
    backend.reviewSubmission({ submissionId: submission._id, decision, reviewNote: note?.trim() || undefined }));

  return (
    <div className={css.actions}>
      {note !== null ? (
        <textarea className={cx(s.input, css.note)} rows={2} autoFocus placeholder="Tell the tester what was wrong or what was great"
          value={note} onChange={(event) => setNote(event.target.value)} aria-label="Note to the tester" />
      ) : null}
      <div className={css.buttons}>
        <button type="button" className={cx(s.btn, s.btnPrimary, size === "large" && css.large)} disabled={action.pending}
          onClick={() => review("approve")} title={`Sends ${local} to the tester`}>
          Approve & pay {usd(reward)}
        </button>
        <button type="button" className={cx(s.btn, s.btnDanger, size === "large" && css.large)} disabled={action.pending}
          onClick={() => review("reject")}>
          Reject
        </button>
        {note === null ? (
          <button type="button" className={cx(s.btn, s.btnQuiet, css.addNote)} onClick={() => setNote("")}>Add a note</button>
        ) : null}
      </div>
      {action.error ? <p className={css.error} role="alert">{action.error}</p> : null}
    </div>
  );
}
