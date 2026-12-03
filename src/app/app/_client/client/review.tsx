"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { IconExternal } from "@/components/icons";
import { celoscanTxUrl } from "@/lib/celo-config";
import { useBackend, type Payout, type Submission, type TaskDetail } from "../data/backend-core";
import { errorMessage, shortAddress } from "../data/format";
import { formatLocal, formatUsd } from "../data/money";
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
  const [pending, setPending] = useState<{ submissionId: Submission["_id"]; decision: Decision } | null>(null);
  const optimistic = pending?.submissionId === submissionId ? pending.decision : null;
  const decide = useCallback(async (decision: Decision, note?: string) => {
    const current = { submissionId, decision };
    setPending(current);
    try {
      await backend.reviewSubmission({ submissionId, decision, reviewNote: note?.trim() || undefined });
      if (decision === "reject") toast("Rejected. The check is open for another tester.");
    } catch (error) {
      toast(errorMessage(error), "bad");
    } finally {
      // Queries already carry the decision when the mutation resolves; a later "Cancel payment" can reopen it.
      setPending((pending) => pending === current ? null : pending);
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

export function useCancelPayout() {
  const backend = useBackend();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const cancel = useCallback(async (payoutId: Payout["_id"]) => {
    setPending(true);
    try {
      await backend.cancelPayout(payoutId);
    } catch (error) {
      toast(errorMessage(error), "bad");
    } finally {
      setPending(false);
    }
  }, [backend, toast]);
  return { pending, cancel };
}

function typing(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/**
 * The report's decision: Approve & pay, Reject and a note. Sticky at the bottom of the viewport while
 * the decision is pending. A approves and R rejects when focus isn't in a text field.
 * Rejecting needs the note: it is the only way the tester learns why, so Reject without one opens the field.
 */
export function DecisionBar({ reward, onDecide, pending, docked }: {
  reward: number;
  onDecide(decision: Decision, note?: string): void;
  pending: boolean;
  /** In the side column on wide screens: no sticky edge, Approve on its own row. */
  docked?: boolean;
}) {
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  // Changed your mind: a click outside the bar puts an empty note field away again.
  useEffect(() => {
    if (!noteOpen || note) return;
    function onPointer(event: PointerEvent) {
      if (bar.current?.contains(event.target as Node)) return;
      setNoteOpen(false);
      setAsking(false);
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [noteOpen, note]);

  const reject = useCallback(() => {
    if (pending) return;
    if (note.trim()) return onDecide("reject", note);
    setNoteOpen(true);
    setAsking(true);
    field.current?.focus();
  }, [note, onDecide, pending]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (pending || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      if (event.key === "a" || event.key === "A") onDecide("approve", note);
      else if (event.key === "r" || event.key === "R") {
        event.preventDefault();
        reject();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [note, onDecide, pending, reject]);

  return (
    <div ref={bar} className={cx(css.bar, docked && css.docked)} role="region" aria-label="Your decision">
      {noteOpen ? (
        <input ref={field} className={cx(s.input, css.note)} autoFocus value={note} disabled={pending} onChange={(event) => setNote(event.target.value)}
          placeholder={asking ? "Why are you rejecting it? The tester will see this" : "Note to the tester"}
          aria-label={asking ? "Why you’re rejecting it" : "Note to the tester"} maxLength={280}
          onKeyDown={(event) => {
            if (event.key === "Enter" && asking && note.trim()) reject();
            else if (event.key === "Escape" && !note) {
              setNoteOpen(false);
              setAsking(false);
            }
          }} />
      ) : null}
      <div className={css.buttons}>
        <Button variant="primary" size="large" className={css.approve} disabled={pending} onClick={() => onDecide("approve", note)}
          aria-keyshortcuts="A" title="Approve and pay (A)">
          Approve & pay <span className={css.approveAmount}>{formatUsd(reward)}</span>
        </Button>
        <Button variant="danger" size="large" disabled={pending} onClick={reject} aria-keyshortcuts="R" title="Reject (R)">
          Reject
        </Button>
        {!noteOpen ? (
          <Button variant="quiet" size="large" className={css.addNote} disabled={pending} onClick={() => setNoteOpen(true)} aria-label="Add a note">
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

const MANUAL_CHECK_REASON = "The payout may have been sent. Check it manually before making another payment.";

/** The backend retries failed payouts: a fresh send when nothing was sent, otherwise an on-chain recheck. */
export function canRetryPayout(task: Pick<TaskDetail, "status">, payout: Pick<Payout, "status"> | null | undefined) {
  return task.status === "in_review" && payout?.status === "failed";
}

/** True while the first attempt may have reached the chain, so retry must only reconcile it. */
export function payoutMayHaveSent(payout: Pick<Payout, "sendStartedAt" | "callsId" | "txHash" | "failureReason" | "error">) {
  return payout.sendStartedAt !== undefined || Boolean(payout.callsId || payout.txHash)
    || payout.failureReason === MANUAL_CHECK_REASON || payout.error === MANUAL_CHECK_REASON;
}

type PaymentState = "reserved" | "sending" | "paid" | "failed" | "released";

/**
 * The reward in USD, the tester's local amount as a quiet note (the stored payout amount once one exists),
 * where it goes, and the state.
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
  const cancelPayout = useCancelPayout();
  const local = payout?.localAmount ?? task.rewardUsdt * (payout?.fxRate ?? rate);
  const state: PaymentState = payout?.status === "paid" ? "paid"
    : payout?.status === "failed" ? "failed"
      : payout?.status === "settling" || approving ? "sending"
        : task.status === "cancelled" || task.status === "expired" ? "released" : "reserved";
  const recheck = payout ? payoutMayHaveSent(payout) : false;

  return (
    <section className={css.payment} aria-labelledby="payment-title">
      <h2 id="payment-title" className={css.sectionTitle}>Payment</h2>
      <div className={css.amountRow}>
        <span className={css.amount}>{formatUsd(task.rewardUsdt)}</span>
        <span className={css.amountAside}>
          {payout?.status === "paid" && payout.localAmount !== undefined ? "" : "≈ "}{formatLocal(task.corridor, local)} for the tester
        </span>
      </div>
      <p className={cx(css.paymentState, state === "failed" && css.failed)}>
        {state === "reserved" && (task.payoutMode === "manual"
          ? "Reserved. Paid when you approve."
          : "Reserved. Paid automatically if the video passes.")}
        {state === "released" && "Returned to your balance."}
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
      {state === "failed" && payout && canRetryPayout(task, payout) ? (
        <div className={cx(css.buttons, css.retry)}>
          <Button disabled={pending || cancelPayout.pending} onClick={() => void retry(payout._id)}>
            {pending ? (recheck ? "Checking…" : "Retrying…") : recheck ? "Check again" : "Retry payment"}
          </Button>
          {!recheck ? (
            <Button variant="quiet" disabled={pending || cancelPayout.pending} onClick={() => void cancelPayout.cancel(payout._id)}>
              {cancelPayout.pending ? "Cancelling…" : "Cancel payment"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
