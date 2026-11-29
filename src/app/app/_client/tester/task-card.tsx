import Link from "next/link";
import type { CorridorSymbol } from "@/lib/celo-config";
import { IconCheck } from "@/components/icons";
import { timeLeft } from "../data/format";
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
}

/**
 * A task as the tester sees it in the feed: what they get in their money first, then how long it takes,
 * what kind of task, which site, time left, and the requirements they already meet.
 * Not-for-you cards are dimmed, can't be opened, and say the one reason.
 */
export function TaskCard({ task, rate, now, meta, match, href }: {
  task: CardTask;
  /** Local units per USD₮. */
  rate: number;
  now: number;
  meta?: TaskMeta;
  match?: TaskMatch;
  /** Absent: a read-only card (the client's "what the tester sees", or not for you). */
  href?: string;
}) {
  const blocked = match && !match.forYou;
  const requirements = meta ? [
    ...(meta.requirements.os ? [osLabel(meta.requirements.os)] : []),
    ...(meta.requirements.paymentMethods ?? []),
  ] : [];
  const left = task.expiresAt - now;
  const facts = [
    meta ? `${meta.estMinutes} min` : null,
    meta ? KIND_LABEL[meta.kind] : null,
    siteOf(task.targetUrl),
  ].filter(Boolean).join(" · ");

  const body = (
    <>
      <span className={css.pay}>
        <span className={css.local}>{formatLocal(task.corridor, task.rewardUsdt * rate)}</span>
        <span className={css.usd}>{formatUsd(task.rewardUsdt)} · {task.corridor}</span>
      </span>
      <span className={css.title}>{task.title}</span>
      <span className={css.facts}>
        <span>{facts}</span>
        <span className={cx(css.left, left < 6 * 3_600_000 && css.leftSoon)}>{timeLeft(task.expiresAt, now)} left</span>
      </span>
      {blocked ? (
        <span className={css.reason}>{match.reason}</span>
      ) : requirements.length ? (
        <span className={css.chips}>
          {requirements.map((label) => (
            <span key={label} className={css.chip}>
              {match?.forYou ? <IconCheck size={13} strokeWidth={2.2} /> : null}{label}
            </span>
          ))}
        </span>
      ) : null}
    </>
  );

  if (href && !blocked) return <Link href={href} className={cx(css.card, css.link)}>{body}</Link>;
  return <div className={cx(css.card, blocked && css.blocked)} aria-disabled={blocked || undefined}>{body}</div>;
}
