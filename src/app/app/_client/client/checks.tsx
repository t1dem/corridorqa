"use client";

import Link from "next/link";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MARKET_LIST } from "@/components/model";
import { useAuth } from "@/components/providers/AppProviders";
import { useBackend, type TaskSummary } from "../data/backend";
import { marketFor, relativeTime, timeLeft } from "../data/format";
import { useNow } from "../data/live-data";
import { formatUsd } from "../data/money";
import { useCheckReports, type CheckReport } from "../data/product";
import { VideoPoster } from "../ui/video";
import { Button, cx, Dropdown, s, Segmented, Skeleton, StateLine, type DropdownOption } from "../ui/ui";
import { checklistOf, groupOf, needsDecision, verdictOf, type Group } from "./checks-model";
import { canRetryPayout, payoutMayHaveSent, useDecision, useRetryPayout } from "./review";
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

const GROUP_ICON: Record<Group, ReactNode> = {
  needs: <><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></>,
  progress: <path d="M10.1 2.18a10 10 0 0 1 3.8 0M13.9 21.82a10 10 0 0 1-3.8 0M17.61 3.72a10 10 0 0 1 2.69 2.7M2.18 13.9a10 10 0 0 1 0-3.8M20.28 17.61a10 10 0 0 1-2.7 2.69M21.82 10.1a10 10 0 0 1 0 3.8M3.72 6.39a10 10 0 0 1 2.7-2.69M6.39 20.28a10 10 0 0 1-2.69-2.7" />,
  done: <><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>,
};

function GroupIcon({ group }: { group: Group }) {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round"
      strokeLinejoin="round" aria-hidden className={cx(css.groupIcon, css[`groupIcon_${group}`])}>{GROUP_ICON[group]}</svg>
  );
}

const DEFAULT_FILTERS: Filters = { query: "", status: "all", country: "all", site: "all" };

// Kept per account for the session so coming back from a report shows the list exactly as it was left.
const remembered: Record<string, Filters> = {};

/** Inside a group: what moves soonest first, finished ones newest first. */
function order(a: TaskSummary, b: TaskSummary) {
  const rank = (task: TaskSummary) => task.status === "claimed" ? 0 : task.status === "in_review" ? 1 : 2;
  return rank(a) - rank(b) || b.updatedAt - a.updatedAt;
}

export function ChecksScreen() {
  const backend = useBackend();
  const auth = useAuth();
  const scope = auth.firebaseUser?.uid ?? (backend.mode === "preview" ? "preview" : "signed-out");
  return <ChecksScreenForUser key={scope} scope={scope} />;
}

function ChecksScreenForUser({ scope }: { scope: string }) {
  const backend = useBackend();
  const me = backend.useMe();
  const tasks = backend.useTasks();
  const reports = useCheckReports();
  const now = useNow(1000);
  const [filters, setFilters] = useState(() => remembered[scope] ?? DEFAULT_FILTERS);
  const query = useDeferredValue(filters.query.trim().toLowerCase());

  const update = (patch: Partial<Filters>) => setFilters((current) => {
    const next = { ...current, ...patch };
    remembered[scope] = next;
    return next;
  });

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
        // One line under the toolbar, like Earnings: what didn't match, and the way back.
        <p className={css.none}>
          {filters.query.trim() ? <>Nothing matches “{filters.query.trim()}”.</> : "No checks match these filters."}
          {filtered ? (
            <>
              {" "}
              <button type="button" className={css.noneClear} onClick={() => update({ query: "", status: "all", country: "all", site: "all" })}>
                {filters.status === "all" && filters.country === "all" && filters.site === "all" ? "Clear search" : "Clear filters"}
              </button>
            </>
          ) : null}
        </p>
      ) : GROUPS.map(({ group, title }) => {
        const items = visible.filter((task) => groupOf(task) === group).sort(order);
        if (!items.length) return null;
        return (
          <section key={group} className={css.group} aria-labelledby={`group-${group}`}>
            <h2 id={`group-${group}`} className={cx(css.groupTitle, group === "needs" && css.groupNeeds)}>
              <GroupIcon group={group} />{title}
            </h2>
            {group === "needs" ? (
              <div className={css.grid}>
                {items.map((task) => <ResultCard key={task._id} task={task} reports={reports} />)}
              </div>
            ) : (
              <ul className={css.rows}>
                {items.map((task) => <Row key={task._id} task={task} now={now} />)}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

/** A recording waiting on the client: the still, title, place, verdict, reward; decide right on it. */
function ResultCard({ task, reports }: { task: TaskSummary; reports: Record<string, CheckReport> | undefined }) {
  const backend = useBackend();
  const detail = backend.useTask(task._id);
  const [hover, setHover] = useState(false);
  const submission = detail?.submissions.find((entry) => entry._id === task.latestVerdict?.submissionId) ?? detail?.submissions[0];
  const report = submission ? reports?.[submission._id] : undefined;
  const market = marketFor(task.corridor);
  const place = report?.recording.city ? `${report.recording.city}, ${market.country}` : market.country;
  const verdict = submission ? verdictOf(submission, report?.steps, checklistOf(task).length) : null;
  const href = `/app/tasks/${task._id}`;
  const payout = task.latestPayout;

  return (
    <article className={css.card} onPointerEnter={(event) => { if (event.pointerType === "mouse") setHover(true); }}
      onPointerLeave={() => setHover(false)}>
      <Link href={href} className={css.posterLink} tabIndex={-1} aria-hidden>
        {submission?.screenshotUrl || submission?.videoUrl ? (
          <VideoPoster poster={submission.screenshotUrl} src={submission.videoUrl} active={hover} className={css.poster} />
        ) : <Skeleton className={css.poster} height="auto" radius={12} />}
      </Link>
      <div className={css.cardBody}>
        <Link href={href} className={css.cardTitle} onFocus={() => setHover(false)}>{task.title}</Link>
        <span className={css.cardPlace}>{place}</span>
        <span className={css.cardResult}>
          {verdict ? <span className={css[`tone_${verdict.tone}`]}>{verdict.text}</span> : <Skeleton width="60%" height={18} />}
          <span className={css.reward}>{formatUsd(task.rewardUsdt)}</span>
        </span>
        {needsDecision(task) && task.latestVerdict ? (
          <CardDecision submissionId={task.latestVerdict.submissionId} />
        ) : payout && canRetryPayout(task, payout) ? (
          <CardRetry payout={payout} />
        ) : null}
      </div>
    </article>
  );
}

/**
 * Approve in one tap; Reject first asks why, because that note is all the tester gets.
 * Clicking or tabbing anywhere else, or Escape, backs out to the two buttons; what was typed stays for next time.
 */
function CardDecision({ submissionId }: { submissionId: NonNullable<TaskSummary["latestVerdict"]>["submissionId"] }) {
  const { decide, optimistic } = useDecision(submissionId);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!asking) return;
    function onPointer(event: PointerEvent) {
      if (!form.current?.contains(event.target as Node)) setAsking(false);
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [asking]);

  if (asking) {
    return (
      <form ref={form} className={css.cardActions} onSubmit={(event) => {
        event.preventDefault();
        if (reason.trim()) void decide("reject", reason);
      }} onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setAsking(false);
      }}>
        <input className={cx(s.input, css.cardReason)} autoFocus value={reason} maxLength={280}
          placeholder="Why? The tester will see this" aria-label="Why you’re rejecting it"
          onChange={(event) => setReason(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape") setAsking(false); }} />
        <Button type="submit" variant="danger" size="small" disabled={!reason.trim() || optimistic !== null}>Reject</Button>
      </form>
    );
  }
  return (
    <div className={css.cardActions}>
      <Button variant="primary" size="small" disabled={optimistic !== null} onClick={() => void decide("approve")}>Approve</Button>
      <Button variant="danger" size="small" disabled={optimistic !== null} onClick={() => setAsking(true)}>Reject</Button>
    </div>
  );
}

function CardRetry({ payout }: { payout: NonNullable<TaskSummary["latestPayout"]> }) {
  const { pending, retry } = useRetryPayout();
  const recheck = payoutMayHaveSent(payout);
  return (
    <div className={css.cardActions}>
      <StateLine tone="bad" className={css.cardStateInline}>Payment failed</StateLine>
      <Button size="small" disabled={pending} onClick={() => void retry(payout._id)}>
        {pending ? (recheck ? "Checking…" : "Retrying…") : recheck ? "Check again" : "Retry"}
      </Button>
    </div>
  );
}

/** In progress or done: one line with the title, where it stands, the country and the reward. */
function Row({ task, now }: { task: TaskSummary; now: number }) {
  const market = marketFor(task.corridor);
  const payout = task.latestPayout;
  const state = payout?.status === "settling" ? { text: "Paying the tester", tone: "progress" as const }
    : task.status === "paid" ? { text: "Paid", aside: payout ? relativeTime(payout.updatedAt, now) : undefined, tone: "muted" as const }
      : task.status === "in_review" ? { text: "Agent is checking", tone: "progress" as const }
        : task.status === "claimed"
          ? { text: "Tester recording", aside: task.activeClaim ? `${timeLeft(task.activeClaim.expiresAt, now)} left` : undefined, tone: "progress" as const }
          : task.status === "open"
            ? { text: task.visibility === "public" ? "Looking for a tester" : "Waiting for your link", aside: `${timeLeft(task.expiresAt, now)} left`, tone: "neutral" as const }
            : { text: task.status === "expired" ? "Expired, nobody took it" : "Cancelled", aside: relativeTime(task.updatedAt, now), tone: "muted" as const };
  return (
    <li>
      <Link href={`/app/tasks/${task._id}`} className={cx(css.row, (task.status === "cancelled" || task.status === "expired") && css.rowClosed)}>
        <span className={css.rowTitle}>{task.title}</span>
        <StateLine tone={state.tone} aside={state.aside} className={css.rowState}>{state.text}</StateLine>
        <span className={css.rowPlace}>{market.country}</span>
        <span className={css.rowReward}>{formatUsd(task.rewardUsdt)}</span>
      </Link>
    </li>
  );
}

/** First load only: the same grid, blank, so nothing moves when the checks arrive. */
function GridSkeleton() {
  return (
    <section className={css.group} aria-busy>
      <Skeleton width={160} height={20} />
      <div className={css.grid}>
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className={css.card}>
            <Skeleton className={css.poster} height="auto" radius={12} />
            <div className={css.cardBody}>
              <Skeleton width="85%" height={20} />
              <Skeleton width="50%" height={16} />
            </div>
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
