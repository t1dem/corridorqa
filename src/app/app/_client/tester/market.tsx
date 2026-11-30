"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { MARKET_LIST, marketByCode } from "@/components/model";
import { marketFor } from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { formatLocal } from "../data/money";
import { useShellNetwork } from "../data/pending";
import { LEVELS, TRUSTED_AFTER, useTaskMatches, useTesterProfile, type EstMinutes, type TaskKind, type TaskMeta } from "../data/product";
import { useTesterBackend, type CountryCode, type NetworkStatus, type OpenTask } from "../data/tester-backend";
import { Button, buttonClass, Dropdown, Segmented, Skeleton } from "../ui/ui";
import { FilterGroup, FilterMenu, FilterRow } from "./filter-menu";
import { BlockedTask, KIND_LABEL, TaskCard } from "./task-card";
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

function isFiltered(filter: Filter) {
  return filter.kinds.length > 0 || filter.minUsd > 0 || filter.maxMinutes !== null;
}

function Feed({ country: networkCountry }: { country?: CountryCode }) {
  const backend = useTesterBackend();
  // Without a country from the network (local dev, or an edge that doesn't send it) the tester picks one.
  const [picked, setPicked] = useState<CountryCode | "all">("all");
  const country = networkCountry ?? (picked === "all" ? undefined : picked);
  const tasks = backend.useOpenTasks(country, networkCountry ?? null);
  // The feed items already carry their metadata; reading it here shares the feed's one subscription.
  const metas = useMemo(() => tasks && Object.fromEntries(tasks.map(({ _id: taskId, kind, estMinutes, requirements }) =>
    [taskId, { taskId, kind, estMinutes, requirements }],
  )), [tasks]);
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
  const filtered = isFiltered(filter);

  const card = (task: OpenTask) => (
    <TaskCard key={task._id} task={task} rate={rates[task.corridor]} now={now} meta={metas?.[task._id]}
      match={matches?.[task._id]} href={`/app/tester/tasks/${task._id}`} />
  );

  return (
    <>
      <h1 className={css.h1}>{market ? `Tasks in ${market.country}` : "Find tasks"}</h1>

      {!networkCountry ? (
        <div className={css.where}>
          <Dropdown label="Country" value={picked} className={css.country}
            options={[{ value: "all" as const, label: "All countries" }, ...MARKET_LIST.map((entry) => ({ value: entry.code, label: entry.country }))]}
            onChange={setPicked} />
          <p className={css.warn}>We could not confirm your network country. You can browse below, but you can’t claim a task until your network can be checked.</p>
        </div>
      ) : null}

      {!tasks ? <CardsSkeleton /> : tasks.length === 0 ? (
        <EmptyFeed country={market?.country} />
      ) : (
        <>
          <section className={css.section} aria-labelledby="for-you">
            <div className={css.sectionHead}>
              <h2 id="for-you" className={css.h2}>{matches ? "For you" : "Open now"}</h2>
              <div className={css.tools}>
                <Segmented label="Sort" value={sort} options={SORTS} onChange={setSort} />
                <TaskFilter filter={filter} onChange={setFilter} rate={rate} corridor={market?.symbol ?? "wBRL"}
                  tasks={tasks} metas={metas} />
              </div>
            </div>
            {forYou.length ? <div className={css.grid}>{forYou.map(card)}</div> : (
              <p className={css.quiet}>
                {filtered ? "Nothing matches these filters." : "Nothing you can take right now."}
                {filtered ? <> <button type="button" className={css.inlineLink} onClick={() => setFilter(NO_FILTER)}>Clear filters</button></> : null}
              </p>
            )}
          </section>
          {notYet.length ? (
            <section className={css.section} aria-labelledby="not-yet">
              <div className={css.notYetHead}>
                <h2 id="not-yet" className={css.h2}>Not for you yet</h2>
                <NextLevel tasks={notYet} rate={rate} corridor={market?.symbol ?? notYet[0].corridor} />
              </div>
              <ul className={css.list}>
                {notYet.map((task) => (
                  <BlockedTask key={task._id} task={task} rate={rates[task.corridor]} meta={metas?.[task._id]}
                    reason={matches?.[task._id]?.reason} />
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}

/**
 * Under "Not for you yet", when some of those tasks pay above the tester's level: how close the next level is
 * and what it opens, in their money.
 */
function NextLevel({ tasks, rate, corridor }: { tasks: OpenTask[]; rate: number; corridor: ReturnType<typeof marketFor>["symbol"] }) {
  const profile = useTesterProfile();
  if (!profile || profile.reputation.level !== "new") return null;
  const toGo = TRUSTED_AFTER - profile.reputation.videosApproved;
  if (toGo <= 0 || !tasks.some((task) => task.rewardUsdt > LEVELS.new.maxRewardUsd)) return null;
  return (
    <p className={css.nextLevel}>
      {toGo} more approved {toGo === 1 ? "video unlocks" : "videos unlock"} tasks up to {formatLocal(corridor, LEVELS.trusted.maxRewardUsd * rate)}.
    </p>
  );
}

const KIND_ICON: Record<TaskKind, ReactNode> = {
  payment: <><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></>,
  signup: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M19 8v6M22 11h-6" /></>,
  browse: <><circle cx="12" cy="12" r="10" /><path d="m16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36z" /></>,
  other: <><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /><circle cx="5" cy="12" r="1" /></>,
};

/** Same menu as the Earnings filter: rows apply at once, each with how many open tasks it leaves on its own. */
function TaskFilter({ filter, onChange, rate, corridor, tasks, metas }: {
  filter: Filter;
  onChange(filter: Filter): void;
  rate: number;
  corridor: ReturnType<typeof marketFor>["symbol"];
  tasks: OpenTask[];
  metas: Record<string, TaskMeta> | undefined;
}) {
  const active = isFiltered(filter);
  const count = (keep: (task: OpenTask, meta: TaskMeta | undefined) => boolean) =>
    tasks.filter((task) => keep(task, metas?.[task._id])).length;
  const kinds = Object.fromEntries((Object.keys(KIND_LABEL) as TaskKind[])
    .map((kind) => [kind, count((_, meta) => meta?.kind === kind)])) as Record<TaskKind, number>;
  const toggleKind = (kind: TaskKind) => {
    const kinds = filter.kinds.includes(kind) ? filter.kinds.filter((entry) => entry !== kind) : [...filter.kinds, kind];
    // Every kind chosen is the same as none chosen.
    onChange({ ...filter, kinds: kinds.length === Object.keys(KIND_LABEL).length ? [] : kinds });
  };

  return (
    <FilterMenu active={active} onClear={() => onChange(NO_FILTER)}>
      {metas ? (
        <FilterGroup label="Kind">
          {/* A kind with no open tasks would only filter to an empty list. */}
          {(Object.keys(KIND_LABEL) as TaskKind[]).filter((kind) => filter.kinds.includes(kind) || kinds[kind]).map((kind) => (
            <FilterRow key={kind} checked={filter.kinds.includes(kind)} onClick={() => toggleKind(kind)} label={KIND_LABEL[kind]}
              icon={KIND_ICON[kind]} count={kinds[kind]} />
          ))}
        </FilterGroup>
      ) : null}
      <FilterGroup label="Pays at least">
        {MIN_PAY.map((usd) => (
          <FilterRow key={usd} single checked={filter.minUsd === usd} onClick={() => onChange({ ...filter, minUsd: usd })}
            label={usd ? formatLocal(corridor, usd * rate) : "Any amount"} count={count((task) => task.rewardUsdt >= usd)} />
        ))}
      </FilterGroup>
      {metas ? (
        <FilterGroup label="Takes at most">
          <FilterRow single checked={filter.maxMinutes === null} onClick={() => onChange({ ...filter, maxMinutes: null })}
            label="Any time" count={tasks.length} />
          {MINUTES.map((minutes) => (
            <FilterRow key={minutes} single checked={filter.maxMinutes === minutes}
              onClick={() => onChange({ ...filter, maxMinutes: minutes })} label={`${minutes} min`}
              count={count((_, meta) => Boolean(meta && meta.estMinutes <= minutes))} />
          ))}
        </FilterGroup>
      ) : null}
    </FilterMenu>
  );
}

function EmptyFeed({ country }: { country?: string }) {
  const profile = useTesterProfile();
  return (
    <div className={css.empty}>
      <h2 className={css.h2}>No open tasks{country ? ` in ${country}` : ""} right now</h2>
      {profile?.telegramLinked ? <p>We’ll message you on Telegram when one matches.</p> : (
        <Link href="/app/profile" className={buttonClass("primary", "large")}>Notify me on Telegram</Link>
      )}
    </div>
  );
}

function CardsSkeleton() {
  return (
    <div className={css.grid} aria-busy>
      {[0, 1, 2, 3].map((index) => <Skeleton key={index} height={208} radius={12} />)}
    </div>
  );
}

/** First paint before the network check answers: the feed's frame, blank. */
function FeedSkeleton() {
  return (
    <div aria-busy>
      <div className={css.h1}><Skeleton width={220} height={36} /></div>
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
