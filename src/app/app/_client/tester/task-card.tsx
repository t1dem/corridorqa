import Link from "next/link";
import type { CorridorSymbol } from "@/lib/celo-config";
import { IconCheck } from "@/components/icons";
import { formatLocal, formatUsd } from "../data/money";
import { osLabel, type TaskMatch, type TaskMeta } from "../data/product";
import { cx } from "../ui/ui";
import css from "./task-card.module.css";

export const KIND_LABEL: Record<TaskMeta["kind"], string> = {
  payment: "Payment",
  signup: "Sign-up",
  browse: "Browse",
  other: "Other",
};

export function siteOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export interface CardTask {
  _id: string;
  title: string;
  targetUrl: string;
  corridor: CorridorSymbol;
  rewardUsdt: number;
  expiresAt: number;
  /** The client's steps, one per line. */
  checklistPrompt?: string;
}

const HOUR = 3_600_000;

/**
 * A task stays open for days (48 h by default), far longer than it takes someone to pick it up, so time left only
 * matters once the end is near.
 */
const SOON = 6 * HOUR;

function endsIn(until: number, now: number) {
  const minutes = Math.max(0, Math.floor((until - now) / 60_000));
  return minutes >= 60 ? `Ends in ${Math.floor(minutes / 60)} h ${minutes % 60} min` : `Ends in ${minutes} min`;
}

function facts(task: CardTask, meta?: TaskMeta) {
  return [meta ? `${meta.estMinutes} min` : null, meta ? KIND_LABEL[meta.kind] : null, siteOf(task.targetUrl)]
    .filter(Boolean).join(" · ");
}

function Pay({ task, rate }: { task: CardTask; rate: number }) {
  return (
    <span className={css.pay}>
      <span className={css.local}>{formatLocal(task.corridor, task.rewardUsdt * rate)}</span>
      <span className={css.usd}>{formatUsd(task.rewardUsdt)}</span>
    </span>
  );
}

const SHOWN_STEPS = 3;

/**
 * A task the tester can take: their money first (and when it ends, if that is soon), then the task and what they will do in it
 * (the client's own steps), and at the foot how long it takes, what kind, which site and the requirements they meet.
 */
export function TaskCard({ task, rate, now, meta, match, href }: {
  task: CardTask;
  /** Local units per USD₮. */
  rate: number;
  now: number;
  meta?: TaskMeta;
  match?: TaskMatch;
  /** No link: the client's New check shows the card as a live preview. */
  href?: string;
}) {
  const requirements = meta ? [
    ...(meta.requirements.os ? [osLabel(meta.requirements.os)] : []),
    ...(meta.requirements.paymentMethods ?? []),
  ] : [];
  const steps = (task.checklistPrompt ?? "").split("\n").map((line) => line.trim()).filter(Boolean);

  const body = (
    <>
      <span className={css.top}>
        <Pay task={task} rate={rate} />
        {task.expiresAt - now < SOON ? <span className={cx(css.end, css.soon)}>{endsIn(task.expiresAt, now)}</span> : null}
      </span>
      <span className={css.title}>{task.title}</span>
      {steps.length ? (
        <ol className={css.steps}>
          {steps.slice(0, SHOWN_STEPS).map((step, index) => <li key={index}>{step}</li>)}
          {steps.length > SHOWN_STEPS ? <li className={css.moreSteps}>+{steps.length - SHOWN_STEPS} more</li> : null}
        </ol>
      ) : null}
      <span className={css.facts}>
        {facts(task, meta)}
        {requirements.map((label) => (
          <span key={label} className={css.need}>
            {" · "}{match?.forYou ? <IconCheck size={13} strokeWidth={2.2} /> : null}{label}
          </span>
        ))}
      </span>
    </>
  );
  return href ? <Link href={href} className={css.card}>{body}</Link> : <div className={css.card}>{body}</div>;
}

/** A task the tester can't take yet: the same row dimmed, the one reason at full ink where time left would be. Not a link. */
export function BlockedTask({ task, rate, meta, reason }: { task: CardTask; rate: number; meta?: TaskMeta; reason?: string }) {
  return (
    <li className={cx(css.row, css.blocked)} aria-disabled>
      <Pay task={task} rate={rate} />
      <span className={css.main}>
        <span className={css.title}>{task.title}</span>
        <span className={css.facts}>{facts(task, meta)}</span>
      </span>
      {reason ? <span className={cx(css.end, css.reason)}>{reason}</span> : null}
    </li>
  );
}
