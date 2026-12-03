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
  const hasTimes = timed.length > 0;

  return (
    <ol className={cx(css.steps, hasTimes && css.timed)}>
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
            {/* Right before the step's name, so the eye goes from the time to what happened at it. */}
            {hasTimes ? (
              <span className={css.time}>
                {result?.atSec !== undefined ? <><PlayMark />{timecode(result.atSec)}</> : null}
              </span>
            ) : null}
            <span className={css.text}>
              <span className={css.title}>{text}</span>
              {result?.note ? <span className={css.note}>{result.note}</span> : null}
            </span>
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

function PlayMark() {
  return (
    <svg width={8} height={10} viewBox="0 0 8 10" aria-hidden className={css.playMark}>
      <path d="M0 0.8v8.4a.6.6 0 0 0 .9.5l6.6-4.2a.6.6 0 0 0 0-1L.9.3A.6.6 0 0 0 0 .8Z" fill="currentColor" />
    </svg>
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
