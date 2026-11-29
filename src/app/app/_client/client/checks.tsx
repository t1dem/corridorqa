"use client";

import Link from "next/link";
import { useDeferredValue, useMemo, useState } from "react";
import { MARKET_LIST } from "@/components/model";
import { useBackend, type TaskSummary } from "../data/backend";
import { marketFor, relativeTime, timeLeft } from "../data/format";
import { useNow } from "../data/live-data";
import { formatLocal, formatUsd } from "../data/money";
import { useCheckReports, type CheckReport } from "../data/product";
import { VideoPoster } from "../ui/video";
import { Button, cx, Dropdown, Segmented, Skeleton, StateLine, type DropdownOption } from "../ui/ui";
import { checklistOf, groupOf, needsDecision, payoutFailed, verdictOf, type Group } from "./checks-model";
import { useDecision, useRetryPayout } from "./review";
import { siteOf } from "../tester/task-card";
import { Welcome } from "./welcome";
import css from "./checks.module.css";

type Status = "all" | Group;
interface Filters { query: string; status: Status; country: string; site: string }

const STATUS_OPTIONS: { value: Status; label: string }[] = [
  { value: "all", label: "All" },
  { value: "needs", label: "Needs you" },
  { value: "progress", label: "In progress" },
  { value: "done", label: "Done" },
];

const GROUPS: { group: Group; title: string }[] = [
  { group: "needs", title: "Needs your decision" },
  { group: "progress", title: "In progress" },
  { group: "done", title: "Done" },
];

// Kept for the session so coming back from a report shows the list exactly as it was left.
let remembered: Filters = { query: "", status: "all", country: "all", site: "all" };

/** Inside a group: what moves soonest first, finished ones newest first. */
function order(a: TaskSummary, b: TaskSummary) {
  const rank = (task: TaskSummary) => task.status === "claimed" ? 0 : task.status === "in_review" ? 1 : 2;
  return rank(a) - rank(b) || b.updatedAt - a.updatedAt;
}

export function ChecksScreen() {
  const backend = useBackend();
  const me = backend.useMe();
  const tasks = backend.useTasks();
  const reports = useCheckReports();
  const now = useNow(1000);
  const [filters, setFilters] = useState(remembered);
  const query = useDeferredValue(filters.query.trim().toLowerCase());

  const update = (patch: Partial<Filters>) => setFilters((current) => (remembered = { ...current, ...patch }));

  // Live listMine returns only the owner's checks; in the preview other shops' tasks share the store.
  const mine = useMemo(() => me && tasks ? tasks.filter((task) => task.ownerId === me._id) : undefined, [me, tasks]);
  const sites = useMemo(() => [...new Set((mine ?? []).map((task) => siteOf(task.targetUrl)))].sort(), [mine]);
  const countries = useMemo(() => new Set((mine ?? []).map((task) => task.targetCountryCode)), [mine]);

  if (mine && mine.length === 0) return <Welcome />;

  const visible = (mine ?? []).filter((task) => {
    if (filters.status !== "all" && groupOf(task) !== filters.status) return false;
    if (filters.country !== "all" && task.targetCountryCode !== filters.country) return false;
    if (filters.site !== "all" && siteOf(task.targetUrl) !== filters.site) return false;
    if (!query) return true;
    const market = marketFor(task.corridor);
    return [task.title, task.targetUrl, market.country, market.city, task.checklistPrompt]
      .some((text) => text.toLowerCase().includes(query));
  });

  const countryOptions: DropdownOption<string>[] = [
    { value: "all", label: "All countries" },
    ...MARKET_LIST.filter((market) => countries.has(market.code)).map((market) => ({ value: market.code, label: market.country })),
  ];
  const siteOptions: DropdownOption<string>[] = [{ value: "all", label: "All sites" }, ...sites.map((site) => ({ value: site, label: site }))];
  const filtered = filters.query !== "" || filters.status !== "all" || filters.country !== "all" || filters.site !== "all";

  return (
    <>
      <h1 className={css.h1}>Checks</h1>
      <div className={css.filters}>
        <label className={css.search}>
          <SearchIcon />
          <input type="search" value={filters.query} onChange={(event) => update({ query: event.target.value })}
            placeholder="Search checks" aria-label="Search checks"
            onKeyDown={(event) => { if (event.key === "Escape") update({ query: "" }); }} />
        </label>
        <Segmented label="Status" value={filters.status} options={STATUS_OPTIONS} onChange={(status) => update({ status })} />
        <div className={css.selects}>
          <Dropdown label="Country" value={filters.country} options={countryOptions} onChange={(country) => update({ country })}
            className={css.select} />
          {sites.length > 1 ? (
            <Dropdown label="Site" value={filters.site} options={siteOptions} onChange={(site) => update({ site })} className={css.select} />
          ) : null}
        </div>
      </div>

      {!mine ? <GridSkeleton /> : visible.length === 0 ? (
        <div className={css.none}>
          <p>No checks match.</p>
          {filtered ? (
            <Button onClick={() => update({ query: "", status: "all", country: "all", site: "all" })}>Clear filters</Button>
          ) : null}
        </div>
      ) : GROUPS.map(({ group, title }) => {
        const items = visible.filter((task) => groupOf(task) === group).sort(order);
        if (!items.length) return null;
        const withVideo = items.filter((task) => task.submissionCount > 0);
        const without = items.filter((task) => task.submissionCount === 0);
        return (
          <section key={group} className={css.group} aria-labelledby={`group-${group}`}>
            <h2 id={`group-${group}`} className={cx(css.groupTitle, group === "needs" && css.groupNeeds)}>{title}</h2>
            {withVideo.length ? (
              <div className={css.grid}>
                {withVideo.map((task) => <ResultCard key={task._id} task={task} reports={reports} now={now} />)}
              </div>
            ) : null}
            {without.length ? (
              <div className={cx(css.grid, css.gridCompact)}>
                {without.map((task) => <StateCard key={task._id} task={task} now={now} />)}
              </div>
            ) : null}
          </section>
        );
      })}
    </>
  );
}

/** A finished or recorded check: the recording's still, title, place, verdict, reward; decide right on it. */
function ResultCard({ task, reports, now }: { task: TaskSummary; reports: Record<string, CheckReport> | undefined; now: number }) {
  const backend = useBackend();
  const detail = backend.useTask(task._id);
  const [hover, setHover] = useState(false);
  const submission = detail?.submissions.find((entry) => entry._id === task.latestVerdict?.submissionId) ?? detail?.submissions[0];
  const report = submission ? reports?.[submission._id] : undefined;
  const market = marketFor(task.corridor);
  const place = report ? `${report.recording.city}, ${market.country}` : market.country;
  const verdict = submission ? verdictOf(submission, report?.steps, checklistOf(task).length) : null;
  const href = `/app/tasks/${task._id}`;
  const payout = task.latestPayout;

  return (
    <article className={css.card} onPointerEnter={(event) => { if (event.pointerType === "mouse") setHover(true); }}
      onPointerLeave={() => setHover(false)}>
      <Link href={href} className={css.cardLink} onFocus={() => setHover(false)}>
        {submission?.screenshotUrl ? (
          <VideoPoster poster={submission.screenshotUrl} src={submission.videoUrl} active={hover} className={css.poster} />
        ) : <Skeleton className={css.poster} height="auto" radius={12} />}
        <span className={css.cardTitle}>{task.title}</span>
      </Link>
      <span className={css.cardPlace}>{place}</span>
      <span className={css.cardResult}>
        {verdict ? <span className={css[`tone_${verdict.tone}`]}>{verdict.text}</span> : <Skeleton width="60%" height={18} />}
        {payout?.status === "paid" ? (
          <span className={css.paid}>{formatLocal(payout.corridor, payout.localAmount ?? payout.rewardUsdt * (payout.fxRate ?? 1))}</span>
        ) : <span className={css.reward}>{formatUsd(task.rewardUsdt)}</span>}
      </span>
      {needsDecision(task) && task.latestVerdict ? (
        <CardDecision submissionId={task.latestVerdict.submissionId} />
      ) : payoutFailed(task) && payout ? (
        <CardRetry payoutId={payout._id} />
      ) : payout?.status === "settling" ? (
        <StateLine className={css.cardState}>Paying the tester…</StateLine>
      ) : task.status === "paid" && payout ? (
        <StateLine tone="muted" className={css.cardState}>Paid {relativeTime(payout.updatedAt, now)}</StateLine>
      ) : null}
    </article>
  );
}

function CardDecision({ submissionId }: { submissionId: NonNullable<TaskSummary["latestVerdict"]>["submissionId"] }) {
  const { decide, optimistic } = useDecision(submissionId);
  return (
    <div className={css.cardActions}>
      <Button variant="primary" size="small" disabled={optimistic !== null} onClick={() => void decide("approve")}>Approve</Button>
      <Button variant="danger" size="small" disabled={optimistic !== null} onClick={() => void decide("reject")}>Reject</Button>
    </div>
  );
}

function CardRetry({ payoutId }: { payoutId: NonNullable<TaskSummary["latestPayout"]>["_id"] }) {
  const { pending, retry } = useRetryPayout();
  return (
    <div className={css.cardActions}>
      <StateLine tone="bad" className={css.cardStateInline}>Payment failed</StateLine>
      <Button size="small" disabled={pending} onClick={() => void retry(payoutId)}>{pending ? "Retrying…" : "Retry"}</Button>
    </div>
  );
}

/** No video yet (or never): no poster, just where it stands and how long is left. */
function StateCard({ task, now }: { task: TaskSummary; now: number }) {
  const market = marketFor(task.corridor);
  const state = task.status === "claimed"
    ? { text: `Tester in ${market.country} recording`, aside: task.activeClaim ? `${timeLeft(task.activeClaim.expiresAt, now)} left` : undefined, tone: "progress" as const }
    : task.status === "open"
      ? { text: task.visibility === "public" ? "Looking for a tester" : "Waiting for your link", aside: `${timeLeft(task.expiresAt, now)} left`, tone: "neutral" as const }
      : { text: task.status === "expired" ? "Expired, nobody took it" : "Cancelled", aside: relativeTime(task.updatedAt, now), tone: "muted" as const };
  return (
    <Link href={`/app/tasks/${task._id}`} className={cx(css.compact, state.tone === "muted" && css.compactClosed)}>
      <StateLine tone={state.tone} aside={state.aside}>{state.text}</StateLine>
      <span className={css.cardTitle}>{task.title}</span>
      <span className={css.compactFoot}>
        <span>{market.country}</span>
        <span className={css.reward}>{formatUsd(task.rewardUsdt)}</span>
      </span>
    </Link>
  );
}

/** First load only: the same grid, blank, so nothing moves when the checks arrive. */
function GridSkeleton() {
  return (
    <section className={css.group} aria-busy>
      <Skeleton width={160} height={20} />
      <div className={css.grid}>
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className={css.card}>
            <Skeleton className={css.poster} height="auto" radius={12} />
            <Skeleton width="85%" height={20} />
            <Skeleton width="50%" height={16} />
          </div>
        ))}
      </div>
    </section>
  );
}

function SearchIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <circle cx="10.75" cy="10.75" r="6" />
      <path d="m15.5 15.5 4 4" />
    </svg>
  );
}
