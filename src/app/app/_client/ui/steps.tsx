"use client";

import { IconCheck, IconClose } from "@/components/icons";
import type { StepResult } from "../data/product";
import { cx } from "./ui";
import { timecode, type Marker } from "./video";
import css from "./steps.module.css";

type Verdict = StepResult["passed"] | undefined;

const MARK_LABEL = { pass: "Passed", fail: "Failed", unclear: "Unclear" } as const;

function markOf(passed: Verdict) {
  return passed === true ? "pass" : passed === false ? "fail" : passed === null ? "unclear" : undefined;
}

/** Step ticks for the scrubber. */
export function stepMarkers(steps: string[], results: StepResult[] | undefined): Marker[] {
  return (results ?? []).flatMap((result) => {
    const mark = markOf(result.passed);
    return result.atSec === undefined || !mark ? [] : [{ atSec: result.atSec, tone: mark, label: steps[result.step] ?? "" }];
  });
}

/**
 * The checklist as a timeline: what the client asked, what the agent saw, and where in the video.
 * A step with a timecode is a button that seeks the video; the step under the playhead is highlighted.
 * Without results (no video yet, or the agent is still checking) it is a plain numbered list.
 */
export function StepTimeline({ steps, results, time, playing, onSeek }: {
  steps: string[];
  results?: StepResult[];
  time?: number;
  playing?: boolean;
  onSeek?(seconds: number): void;
}) {
  const byStep = new Map((results ?? []).map((result) => [result.step, result]));
  // The playing step is the last one whose timecode is behind the playhead.
  const timed = (results ?? []).filter((result) => result.atSec !== undefined).sort((a, b) => a.atSec! - b.atSec!);
  const current = time === undefined || (!playing && time === 0)
    ? undefined
    : [...timed].reverse().find((result) => result.atSec! <= time + 0.05)?.step;

  return (
    <ol className={css.steps}>
      {steps.map((text, index) => {
        const result = byStep.get(index);
        const mark = markOf(result?.passed);
        const seekable = onSeek && result?.atSec !== undefined;
        const body = (
          <>
            <span className={cx(css.mark, mark && css[mark])} aria-label={mark ? MARK_LABEL[mark] : undefined}>
              {mark === "pass" ? <IconCheck size={16} strokeWidth={2} />
                : mark === "fail" ? <IconClose size={16} strokeWidth={2} />
                  : mark === "unclear" ? <span aria-hidden>?</span>
                    : <span aria-hidden>{index + 1}</span>}
            </span>
            <span className={css.text}>
              <span className={css.title}>{text}</span>
              {result?.note ? <span className={css.note}>{result.note}</span> : null}
            </span>
            {result?.atSec !== undefined ? <span className={css.time}>{timecode(result.atSec)}</span> : null}
          </>
        );
        return (
          <li key={index} className={cx(css.step, current === index && css.current)}>
            {seekable ? (
              <button type="button" className={css.row} onClick={() => onSeek(result.atSec!)}
                aria-current={current === index ? "step" : undefined}
                aria-label={`${text}. ${mark ? MARK_LABEL[mark] + ". " : ""}Play from ${timecode(result.atSec!)}`}>
                {body}
              </button>
            ) : <div className={css.row}>{body}</div>}
          </li>
        );
      })}
    </ol>
  );
}

/** A proof shown because it failed or was not checked; passed proofs are filtered out by the caller. */
export interface Proof { label: string; passed: false | undefined }

/** The four facts that make a recording trustworthy, one short line each. */
export function ProofList({ proofs }: { proofs: Proof[] }) {
  return (
    <ul className={css.proofs}>
      {proofs.map((proof) => (
        <li key={proof.label} className={cx(css.proof, proof.passed === false && css.proofFail, proof.passed === undefined && css.proofUnknown)}>
          <span className={css.proofMark} aria-label={proof.passed === false ? "Failed" : "Not checked"}>
            {proof.passed === false ? <IconClose size={16} strokeWidth={2} /> : "–"}
          </span>
          {proof.label}
        </li>
      ))}
    </ul>
  );
}
