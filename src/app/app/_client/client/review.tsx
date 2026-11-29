"use client";

import { useCallback, useEffect, useState } from "react";
import { IconExternal } from "@/components/icons";
import { celoscanTxUrl } from "@/lib/celo-config";
import { useBackend, type Payout, type Submission, type TaskDetail } from "../data/backend";
import { errorMessage, shortAddress } from "../data/format";
import { formatLocal, formatRate, formatUsd } from "../data/money";
import { useToast } from "../ui/toast";
import { Button, cx, s } from "../ui/ui";
import css from "./review.module.css";

export type Decision = "approve" | "reject";

/**
 * Approve / reject with the result shown at once. The mutation runs behind it; if it fails the screen
 * goes back to the decision and a toast says why.
 */
export function useDecision(submissionId: Submission["_id"]) {
  const backend = useBackend();
  const toast = useToast();
  const [optimistic, setOptimistic] = useState<Decision | null>(null);
  const decide = useCallback(async (decision: Decision, note?: string) => {
    setOptimistic(decision);
    try {
      await backend.reviewSubmission({ submissionId, decision, reviewNote: note?.trim() || undefined });
      if (decision === "reject") toast("Rejected. The check is open for another tester.");
    } catch (error) {
      setOptimistic(null);
      toast(errorMessage(error), "bad");
    }
  }, [backend, submissionId, toast]);
  return { optimistic, decide };
}

export function useRetryPayout() {
  const backend = useBackend();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const retry = useCallback(async (payoutId: Payout["_id"]) => {
    setPending(true);
    try {
      await backend.retryPayout(payoutId);
    } catch (error) {
      toast(errorMessage(error), "bad");
    } finally {
      setPending(false);
    }
  }, [backend, toast]);
  return { pending, retry };
}

function typing(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/**
 * The report's decision: Approve & pay, Reject and an optional note. Sticky at the bottom of the viewport while
 * the decision is pending. A approves and R rejects when focus isn't in a text field.
 */
export function DecisionBar({ reward, onDecide }: {
  reward: number;
  onDecide(decision: Decision, note?: string): void;
}) {
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (event.key === "a" || event.key === "A") onDecide("approve", note);
      else if (event.key === "r" || event.key === "R") onDecide("reject", note);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [note, onDecide]);

  return (
    <div className={css.bar} role="region" aria-label="Your decision">
      {noteOpen ? (
        <input className={cx(s.input, css.note)} autoFocus value={note} onChange={(event) => setNote(event.target.value)}
          placeholder="Note to the tester" aria-label="Note to the tester" maxLength={280}
          onKeyDown={(event) => { if (event.key === "Escape" && !note) setNoteOpen(false); }} />
      ) : null}
      <div className={css.buttons}>
        <Button variant="primary" size="large" className={css.approve} onClick={() => onDecide("approve", note)}
          aria-keyshortcuts="A" title="Approve and pay (A)">
          Approve & pay <span className={css.approveAmount}>{formatUsd(reward)}</span>
        </Button>
        <Button variant="danger" size="large" onClick={() => onDecide("reject", note)} aria-keyshortcuts="R" title="Reject (R)">
          Reject
        </Button>
        {!noteOpen ? (
          <Button variant="quiet" size="large" className={css.addNote} onClick={() => setNoteOpen(true)} aria-label="Add a note">
            <NoteIcon /><span className={css.addNoteLabel}>Add a note</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function NoteIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"
      strokeLinejoin="round" aria-hidden className={css.noteIcon}>
      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
    </svg>
  );
}

/** A retry is only safe when nothing could have left the wallet on the first attempt. */
function retrySafe(payout: Payout) {
  return payout.sendStartedAt === undefined && !payout.callsId && !payout.txHash;
}

type PaymentState = "reserved" | "sending" | "paid" | "failed" | "released";

/**
 * Amount → local amount, rate, where it goes, and the state. The one designed moment of the app lives here:
 * on approve, the USD figure turns into the tester's local amount in place, then settles on "Paid · tx".
 */
export function PaymentBlock({ task, submission, payout, approving, preview, rate }: {
  task: Pick<TaskDetail, "rewardUsdt" | "corridor" | "status" | "payoutMode">;
  submission?: Submission | null;
  payout: TaskDetail["payout"] | undefined;
  approving: boolean;
  preview: boolean;
  /** Local units per USD₮ before a payout fixes the rate. */
  rate: number;
}) {
  const { pending, retry } = useRetryPayout();
  const local = payout?.localAmount ?? task.rewardUsdt * (payout?.fxRate ?? rate);
  const state: PaymentState = payout?.status === "paid" ? "paid"
    : payout?.status === "failed" ? "failed"
      : payout?.status === "settling" || approving ? "sending"
        : task.status === "cancelled" || task.status === "expired" ? "released" : "reserved";
  const converted = state === "sending" || state === "paid" || state === "failed";

  return (
    <section className={css.payment} aria-labelledby="payment-title">
      <h2 id="payment-title" className={css.sectionTitle}>Payment</h2>
      <div className={css.amountRow}>
        <span className={cx(css.flip, converted && css.flipped)} aria-live="polite">
          <span className={css.flipUsd}>{formatUsd(task.rewardUsdt)}</span>
          <span className={cx(css.flipLocal, state === "paid" && css.paid)}>{formatLocal(task.corridor, local)}</span>
        </span>
        <span className={css.amountAside}>
          {converted ? `${formatUsd(task.rewardUsdt)} at ${formatRate(payout?.fxRate ?? rate)} ${task.corridor}`
            : `≈ ${formatLocal(task.corridor, local)} for the tester`}
        </span>
      </div>
      <p className={cx(css.paymentState, state === "failed" && css.failed)}>
        {state === "reserved" && (task.payoutMode === "manual"
          ? "Reserved from your balance. Paid when you approve."
          : "Reserved from your balance. Paid on its own when the agent passes the video.")}
        {state === "released" && "Nothing reserved. The amount went back to your balance."}
        {state === "sending" && <>Sending to {submission ? `@${submission.testerHandle}` : "the tester"}<span className={css.dots} aria-hidden /></>}
        {state === "paid" && (payout?.txHash ? (
          <>Paid · <a className={s.extLink} href={celoscanTxUrl(payout.txHash)} target="_blank" rel="noreferrer">
            <span className={s.mono}>{shortAddress(payout.txHash)}</span><IconExternal size={13} /></a></>
        ) : preview ? "Paid · sample payment, nothing on chain" : "Paid")}
        {state === "failed" && (payout?.failureReason ?? payout?.error ?? "The payment didn’t go through.")}
      </p>
      {payout ? (
        <p className={css.paymentMeta}>To <span className={s.mono}>{shortAddress(payout.recipientWallet)}</span></p>
      ) : null}
      {state === "failed" && payout && retrySafe(payout) ? (
        <Button className={css.retry} disabled={pending} onClick={() => void retry(payout._id)}>
          {pending ? "Retrying…" : "Retry payment"}
        </Button>
      ) : null}
    </section>
  );
}
