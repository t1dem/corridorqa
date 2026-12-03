/** What a check is doing right now, in the client's words. Shared by the Checks grid, the report and the shell. */

import type { Submission, TaskDetail, TaskSummary } from "../data/backend-core";
import type { Tone } from "../data/format";
import type { StepResult } from "../data/product";

/** A video the agent passed or flagged, that the client hasn't approved or rejected yet. */
export function needsDecision(task: TaskSummary) {
  const verdict = task.latestVerdict;
  return task.status === "in_review" && !task.latestPayout && verdict !== null && !verdict.reviewDecision
    && (verdict.status === "approved" || verdict.status === "needs_review");
}

export function payoutFailed(task: Pick<TaskSummary, "latestPayout">) {
  return task.latestPayout?.status === "failed";
}

/** Anything the client has to act on: a decision, or a payment to retry. */
export function needsYou(task: TaskSummary) {
  return needsDecision(task) || payoutFailed(task);
}

export type Group = "needs" | "progress" | "done";

export function groupOf(task: TaskSummary): Group {
  if (needsYou(task)) return "needs";
  if (task.status === "open" || task.status === "claimed" || task.status === "in_review"
    || task.latestPayout?.status === "settling") return "progress";
  return "done";
}

/** The submission waiting for approve/reject, if any. Only one can wait at a time. */
export function reviewable(task: TaskDetail, submission: Submission) {
  return task.status === "in_review" && !task.payout && !submission.reviewDecision
    && (submission.verdictStatus === "approved" || submission.verdictStatus === "needs_review");
}

export interface Verdict { text: string; tone: Tone }

/**
 * The result in about three words. Step results say it best; without them the agent's
 * verdict status is used.
 */
export function verdictOf(submission: Pick<Submission, "verdictStatus" | "verdictChecks">, steps: StepResult[] | undefined, total: number): Verdict {
  switch (submission.verdictStatus) {
    case "pending": return { text: "Agent is checking", tone: "neutral" };
    case "rejected_fraud": return { text: "Blocked: looks fake", tone: "bad" };
    case "rejected_injection": return { text: "Blocked: hidden instructions", tone: "bad" };
  }
  if (steps?.length) {
    const failed = steps.filter((step) => step.passed === false);
    const unclear = steps.filter((step) => step.passed === null);
    if (failed.length === 1) return { text: `Problem at step ${failed[0].step + 1}`, tone: "bad" };
    if (failed.length > 1) return { text: `Problems at ${failed.length} steps`, tone: "bad" };
    if (unclear.length) return { text: `${unclear.length} ${unclear.length === 1 ? "step" : "steps"} unclear`, tone: "attention" };
    return { text: total === 1 ? "The step passes" : `All ${total} steps pass`, tone: "neutral" };
  }
  const failedChecks = submission.verdictChecks.filter((check) => !check.passed).length;
  if (submission.verdictStatus === "needs_review") {
    return { text: failedChecks ? `${failedChecks} checks need a look` : "Needs a look", tone: "attention" };
  }
  return { text: "Passed all checks", tone: "neutral" };
}

export function checklistOf(task: Pick<TaskSummary, "checklistPrompt">) {
  return task.checklistPrompt.split("\n").map((line) => line.trim()).filter(Boolean);
}
