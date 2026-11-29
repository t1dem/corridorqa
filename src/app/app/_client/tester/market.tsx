"use client";

import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { MARKET_LIST, marketByCode } from "@/components/model";
import { marketFor } from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { formatLocal, formatUsd } from "../data/money";
import { useShellNetwork } from "../data/pending";
import {
  LEVELS, TRUSTED_AFTER, useEarnings, useTaskMatches, useTaskMetas, useTesterProfile,
  type EstMinutes, type TaskKind, type TaskMeta,
} from "../data/product";
import { useTesterBackend, type CountryCode, type NetworkStatus, type OpenTask } from "../data/tester-backend";
import { Sheet, SheetGroup } from "../ui/sheet";
import { Button, buttonClass, Chip, cx, Dropdown, Segmented, Skeleton } from "../ui/ui";
import { KIND_LABEL, TaskCard } from "./task-card";
import css from "./market.module.css";

/**
 * Testers only see tasks for the country their network is in right now: the verifier checks the same thing
 * when the video arrives, so a task from anywhere else would be 20 minutes of recording for nothing.
 */
export function TesterMarketScreen() {
  const network = useShellNetwork();
  if (!network) return <FeedSkeleton />;
  if (network.status === "vpn") return <Blocked network={network} />;
  if (network.status === "unsupported") return <Unsupported network={network} />;
  if (network.status === "ok" && network.countryCode) return <Feed country={network.countryCode} />;
  return <Feed />;
}

type Sort = "pay" | "quick" | "ending";
interface Filter { kinds: TaskKind[]; minUsd: number; maxMinutes: EstMinutes | null }

const SORTS: { value: Sort; label: string }[] = [
  { value: "pay", label: "Pays most" },
  { value: "quick", label: "Quickest" },
  { value: "ending", label: "Ending soon" },
];
const NO_FILTER: Filter = { kinds: [], minUsd: 0, maxMinutes: null };
const MIN_PAY = [0, 1.2, 1.5];
const MINUTES: EstMinutes[] = [2, 5, 10];

function sorter(sort: Sort, metas: Record<string, TaskMeta> | undefined) {
  return (a: OpenTask, b: OpenTask) => {
    if (sort === "pay") return b.rewardUsdt - a.rewardUsdt || a.expiresAt - b.expiresAt;
    if (sort === "ending") return a.expiresAt - b.expiresAt;
    return (metas?.[a._id]?.estMinutes ?? 99) - (metas?.[b._id]?.estMinutes ?? 99) || b.rewardUsdt - a.rewardUsdt;
  };
}

function passes(task: OpenTask, filter: Filter, meta: TaskMeta | undefined) {
  if (task.rewardUsdt < filter.minUsd) return false;
  if (filter.kinds.length && (!meta || !filter.kinds.includes(meta.kind))) return false;
  if (filter.maxMinutes && (!meta || meta.estMinutes > filter.maxMinutes)) return false;
  return true;
}

function Feed({ country: networkCountry }: { country?: CountryCode }) {
  const backend = useTesterBackend();
  // Without a country from the network (local dev, or an edge that doesn't send it) the tester picks one.
  const [picked, setPicked] = useState<CountryCode | "all">("all");
  const country = networkCountry ?? (picked === "all" ? undefined : picked);
  const tasks = backend.useOpenTasks(country);
  const metas = useTaskMetas();
  const matches = useTaskMatches(tasks, networkCountry ?? null);
  const { rates } = useCorridorRates();
  const now = useNow(30_000);
  const [sort, setSort] = useState<Sort>("pay");
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const market = country ? marketByCode(country) : undefined;
  const rate = rates[market?.symbol ?? "wBRL"];

  const shown = useMemo(() => (tasks ?? [])
    .filter((task) => passes(task, filter, metas?.[task._id]))
    .sort(sorter(sort, metas)), [tasks, filter, metas, sort]);
  const forYou = matches ? shown.filter((task) => matches[task._id]?.forYou) : shown;
  const notYet = matches ? shown.filter((task) => !matches[task._id]?.forYou) : [];

  const card = (task: OpenTask) => (
    <TaskCard key={task._id} task={task} rate={rates[task.corridor]} now={now} meta={metas?.[task._id]}
      match={matches?.[task._id]} href={`/app/tester/tasks/${task._id}`} />
  );

  return (
    <>
      <EarningsStrip />

      <div className={css.head}>
        <h1 className={css.h1}>{market ? `Tasks in ${market.country}` : "Find tasks"}</h1>
        {!networkCountry ? (
          <Dropdown label="Country" value={picked} className={css.country}
            options={[{ value: "all" as const, label: "All countries" }, ...MARKET_LIST.map((entry) => ({ value: entry.code, label: entry.country }))]}
            onChange={setPicked} />
        ) : null}
      </div>
      {!networkCountry ? (
        <p className={css.warn}>We couldn’t tell which country your network is in. Only take tasks for the country you’re in now: the video is checked against it.</p>
      ) : null}

      <div className={css.toolbar}>
        <Segmented label="Sort" value={sort} options={SORTS} onChange={setSort} />
        <FilterSheet filter={filter} onChange={setFilter} rate={rate} corridor={market?.symbol ?? "wBRL"}
          hasMeta={Boolean(metas)} count={(tasks ?? []).filter((task) => passes(task, filter, metas?.[task._id])).length} />
      </div>

      {!tasks ? <CardsSkeleton /> : tasks.length === 0 ? (
        <EmptyFeed country={market?.country} />
      ) : (
        <>
          <section className={css.section} aria-labelledby="for-you">
            <h2 id="for-you" className={css.h2}>{matches ? "For you" : "Open now"}</h2>
            {forYou.length ? <div className={css.grid}>{forYou.map(card)}</div> : (
              <p className={css.quiet}>
                {filter === NO_FILTER ? "Nothing you can take right now." : "Nothing matches these filters."}
                {filter !== NO_FILTER ? <> <button type="button" className={css.inlineLink} onClick={() => setFilter(NO_FILTER)}>Clear filters</button></> : null}
              </p>
            )}
          </section>
          {notYet.length ? (
            <section className={css.section} aria-labelledby="not-yet">
              <h2 id="not-yet" className={css.h2}>Not for you yet</h2>
              <div className={css.grid}>{notYet.map(card)}</div>
            </section>
          ) : null}
          <p className={css.foot}>Take a task and you get 20 minutes to record it. Amounts are at today’s rate.</p>
        </>
      )}
    </>
  );
}

/** This week's earnings in the tester's money, and how far they are from the next level. */
function EarningsStrip() {
  const earnings = useEarnings();
  const profile = useTesterProfile();
  const { rates } = useCorridorRates();
  if (!earnings || !profile) return null;
  const { reputation } = profile;
  const trusted = reputation.level === "trusted";
  const progress = Math.min(1, reputation.videosApproved / TRUSTED_AFTER);

  return (
    <section className={css.strip} aria-label="Your earnings and level">
      <div className={css.earned}>
        <span className={css.earnedAmount}>{formatLocal(earnings.corridor, earnings.weekUsd * rates[earnings.corridor])}</span>
        <span className={css.earnedLabel}>earned this week · {formatUsd(earnings.weekUsd)} · {earnings.corridor}</span>
      </div>
      <Link href="/app/tester/work" className={css.level}>
        <span className={css.levelName}>{LEVELS[reputation.level].label} tester</span>
        {trusted ? (
          <span className={css.levelNext}>Tasks up to {formatUsd(LEVELS.trusted.maxRewardUsd)}, {LEVELS.trusted.maxHolds} at a time</span>
        ) : (
          <>
            <span className={css.levelNext}>
              {reputation.videosApproved} of {TRUSTED_AFTER} approved videos to Trusted, which unlocks tasks up to {formatUsd(LEVELS.trusted.maxRewardUsd)}
            </span>
            <span className={css.levelBar} aria-hidden><span style={{ transform: `scaleX(${progress})` }} /></span>
          </>
        )}
      </Link>
    </section>
  );
}

function FilterSheet({ filter, onChange, rate, corridor, hasMeta, count }: {
  filter: Filter;
  onChange(filter: Filter): void;
  rate: number;
  corridor: ReturnType<typeof marketFor>["symbol"];
  hasMeta: boolean;
  count: number;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const active = filter.kinds.length + (filter.minUsd ? 1 : 0) + (filter.maxMinutes ? 1 : 0);
  const toggleKind = (kind: TaskKind) => onChange({
    ...filter,
    kinds: filter.kinds.includes(kind) ? filter.kinds.filter((entry) => entry !== kind) : [...filter.kinds, kind],
  });

  return (
    <Sheet open={open} onClose={close} title="Filter tasks"
      trigger={(
        <button type="button" className={buttonClass("secondary", "medium", cx(css.filterButton, active > 0 && css.filterOn))}
          aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)}>
          <FilterIcon />Filter{active ? ` · ${active}` : ""}
        </button>
      )}
      footer={(
        <>
          <Button variant="quiet" disabled={!active} onClick={() => onChange(NO_FILTER)}>Clear</Button>
          <Button variant="primary" onClick={close}>Show {count} {count === 1 ? "task" : "tasks"}</Button>
        </>
      )}>
      {hasMeta ? (
        <SheetGroup label="Kind">
          {(Object.keys(KIND_LABEL) as TaskKind[]).map((kind) => (
            <Chip key={kind} selected={filter.kinds.includes(kind)} onClick={() => toggleKind(kind)}>{KIND_LABEL[kind]}</Chip>
          ))}
        </SheetGroup>
      ) : null}
      <SheetGroup label="Pays at least">
        {MIN_PAY.map((usd) => (
          <Chip key={usd} selected={filter.minUsd === usd} onClick={() => onChange({ ...filter, minUsd: usd })}>
            {usd ? formatLocal(corridor, usd * rate) : "Any"}
          </Chip>
        ))}
      </SheetGroup>
      {hasMeta ? (
        <SheetGroup label="Takes at most">
          <Chip selected={filter.maxMinutes === null} onClick={() => onChange({ ...filter, maxMinutes: null })}>Any</Chip>
          {MINUTES.map((minutes) => (
            <Chip key={minutes} selected={filter.maxMinutes === minutes} onClick={() => onChange({ ...filter, maxMinutes: minutes })}>
              {minutes} min
            </Chip>
          ))}
        </SheetGroup>
      ) : null}
    </Sheet>
  );
}

function EmptyFeed({ country }: { country?: string }) {
  const profile = useTesterProfile();
  return (
    <div className={css.empty}>
      <h2 className={css.h2}>No open tasks{country ? ` in ${country}` : ""} right now</h2>
      <p>New tasks usually come in on weekdays during the day, local time. They go to whoever takes them first.</p>
      {profile?.telegramLinked ? <p>We’ll message you on Telegram when one matches.</p> : (
        <Link href="/app/profile" className={buttonClass("primary", "large")}>Notify me on Telegram</Link>
      )}
    </div>
  );
}

function CardsSkeleton() {
  return (
    <div className={css.grid} aria-busy>
      {[0, 1, 2].map((index) => <Skeleton key={index} height={164} radius={12} />)}
    </div>
  );
}

/** First paint before the network check answers: the feed's frame, blank. */
function FeedSkeleton() {
  return (
    <div aria-busy>
      <div className={css.strip}><Skeleton width={220} height={60} /></div>
      <div className={css.head}><Skeleton width={200} height={28} /></div>
      <div className={css.toolbar}><Skeleton width={300} height={36} /></div>
      <CardsSkeleton />
    </div>
  );
}

function Blocked({ network }: { network: NetworkStatus }) {
  return (
    <div className={css.gate}>
      <h1 className={css.h1}>Turn off your VPN</h1>
      <p>
        Your connection goes through a VPN or a server{network.observedCountry ? ` (${network.observedCountry})` : ""}.
        Clients pay for tests on a real local network, so videos sent this way are rejected.
      </p>
      <p>Switch to mobile data or your home Wi‑Fi, then check again.</p>
      <Button variant="primary" size="large" onClick={() => window.location.reload()}>Check again</Button>
    </div>
  );
}

function Unsupported({ network }: { network: NetworkStatus }) {
  return (
    <div className={css.gate}>
      <h1 className={css.h1}>No tasks where you are yet</h1>
      <p>
        Your network is in {network.observedCountry ?? "a country"} we don’t cover yet. Tasks are open to testers in{" "}
        {MARKET_LIST.map((entry) => entry.country).join(", ")}.
      </p>
      <p>If you travel to one of them, open this page there and its tasks show up.</p>
    </div>
  );
}

function FilterIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <path d="M4 7h16M7 12h10M10 17h4" />
    </svg>
  );
}
