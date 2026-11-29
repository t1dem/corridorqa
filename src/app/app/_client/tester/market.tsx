"use client";

import Link from "next/link";
import { useState } from "react";
import { IconArrow } from "@/components/icons";
import { MARKET_LIST, marketByCode } from "@/components/model";
import { hostOf, localAmount, marketFor, timeLeft, usd } from "../data/format";
import { useCorridorRates, useNow } from "../data/live-data";
import { useTesterBackend, type CountryCode, type NetworkStatus, type OpenTask } from "../data/tester-backend";
import { cx, Loading, s, ViewTabs } from "../ui/ui";
import css from "./market.module.css";

/**
 * Testers only see tasks for the country their network is in right now: the verifier checks the same thing
 * when the video arrives, so a task from anywhere else would be 20 minutes of recording for nothing.
 */
export function TesterMarketScreen() {
  const backend = useTesterBackend();
  const network = backend.useNetwork();

  if (!network) return <Loading>Checking your network…</Loading>;
  if (network.status === "vpn") return <Blocked network={network} />;
  if (network.status === "unsupported") return <Unsupported network={network} />;
  if (network.status === "ok" && network.countryCode) return <CountryTasks country={network.countryCode} />;
  return <AnyCountryTasks />;
}

function CountryTasks({ country }: { country: CountryCode }) {
  const backend = useTesterBackend();
  const tasks = backend.useOpenTasks(country);
  const market = marketByCode(country);

  return (
    <>
      <div className={s.pageBar}>
        <h1 className={s.pageBarTitle}>Tasks in {market?.country ?? country}</h1>
      </div>
      <p className={css.lede}>
        Your phone is on a network in {market?.country ?? country}, so these are the tasks you can do right now.
      </p>
      <TaskList tasks={tasks} emptyText={`No open tasks in ${market?.country ?? country} right now. New ones show up here as soon as a client posts them.`} />
    </>
  );
}

type Filter = CountryCode | "all";

/** No country from the network (local dev, or an edge that doesn't send it): fall back to a manual filter, with a warning. */
function AnyCountryTasks() {
  const backend = useTesterBackend();
  const [filter, setFilter] = useState<Filter>("all");
  const tasks = backend.useOpenTasks(filter === "all" ? undefined : filter);
  const options = [
    { value: "all" as Filter, label: "All" },
    ...MARKET_LIST.map((market) => ({ value: market.code as Filter, label: market.country })),
  ];

  return (
    <>
      <div className={s.pageBar}>
        <h1 className={s.pageBarTitle}>Find tasks</h1>
        <div className={s.pageBarEnd}>
          <ViewTabs label="Country" value={filter} options={options} onChange={setFilter} />
        </div>
      </div>
      <p className={css.warn}>
        We couldn’t tell which country your network is in. Only take tasks for the country you’re in now,
        the video is checked against it.
      </p>
      <TaskList tasks={tasks} emptyText="No open tasks right now. Check back in a little while." />
    </>
  );
}

function TaskList({ tasks, emptyText }: { tasks: OpenTask[] | undefined; emptyText: string }) {
  const { rates, live } = useCorridorRates();
  const now = useNow(30_000);
  if (!tasks) return <Loading />;
  if (tasks.length === 0) return <div className={s.emptyState}><h2>Nothing open</h2><p>{emptyText}</p></div>;

  return (
    <>
      <div className={css.list}>
        {tasks.map((task) => {
          const market = marketFor(task.corridor);
          return (
            <Link key={task._id} href={`/app/tester/tasks/${task._id}`} className={css.task}>
              <span className={css.taskMain}>
                <span className={css.taskTitle}>{task.title}</span>
                <span className={css.taskMeta}>
                  {hostOf(task.targetUrl)} · {market.city} · open {timeLeft(task.expiresAt, now)} more
                </span>
              </span>
              <span className={css.pay}>
                <span className={css.payLocal}>≈ {localAmount(task.corridor, task.rewardUsdt * rates[task.corridor])}</span>
                <span className={css.payUsd}>{usd(task.rewardUsdt)}</span>
              </span>
              <IconArrow size={16} className={css.arrow} />
            </Link>
          );
        })}
      </div>
      <p className={css.foot}>
        Take a task and you get 20 minutes to record it. {live ? "Amounts use the live Textile rate." : "Amounts are approximate until the live rate loads."}
      </p>
    </>
  );
}

function Blocked({ network }: { network: NetworkStatus }) {
  return (
    <div className={css.gate}>
      <h1>Turn off your VPN</h1>
      <p>
        Your connection goes through a VPN or a server{network.observedCountry ? ` (${network.observedCountry})` : ""}.
        Clients pay for tests on a real local network, so videos sent this way are rejected.
      </p>
      <p>Switch to mobile data or your home Wi‑Fi, then check again.</p>
      <button type="button" className={cx(s.btn, s.btnPrimary)} onClick={() => window.location.reload()}>Check again</button>
    </div>
  );
}

function Unsupported({ network }: { network: NetworkStatus }) {
  return (
    <div className={css.gate}>
      <h1>No tasks where you are yet</h1>
      <p>
        Your network is in {network.observedCountry ?? "a country"} we don’t cover yet. Tasks are open to testers in{" "}
        {MARKET_LIST.map((market) => market.country).join(", ")}.
      </p>
      <p>If you travel to one of them, open this page there and its tasks show up.</p>
    </div>
  );
}
