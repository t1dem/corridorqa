"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { MARKETS, type CheckItem, type Market } from "./model";
import { BrandMark, IconGear, IconInbox, IconSearch, IconSidebar, IconTarget } from "./icons";
import { CheckDetail } from "./workspace/CheckDetail";
import { CommandPalette, type PaletteAction } from "./workspace/CommandPalette";
import { DEMO_CHECKS, DEMO_CORRIDORS, DEMO_MISSIONS, DEMO_RAILS } from "./workspace/demo-data";
import { Inbox } from "./workspace/Inbox";
import { Missions, NewMissionDialog, type NewMissionInput } from "./workspace/Missions";
import { Settings } from "./workspace/Settings";
import type { MissionView, View, WorkspaceData } from "./workspace/types";
import { MarketChip } from "./workspace/ui";
import { useLiveData } from "./workspace/useLiveData";

type Mode = "demo" | "live";

/** Demo "new mission" links point at the seeded live mission for that market so the link really opens. */
const SEEDED: Partial<Record<Market["code"], string>> = { BR: "msn-br-01", NG: "msn-ng-02", ID: "msn-id-03" };

function marketTone(checks: CheckItem[], code: Market["code"]): "bad" | "warn" | "ok" {
  const mine = checks.filter((c) => c.market.code === code);
  if (mine.some((c) => c.status === "review")) return "warn";
  if (mine.some((c) => c.status === "blocked")) return "bad";
  return "ok";
}

export default function WorkspaceShell({ mode }: { mode: Mode }) {
  const live = mode === "live";
  const { data: liveData, rates: liveRates, reloadMissions } = useLiveData(live);
  const [demoMissions, setDemoMissions] = useState<MissionView[]>(DEMO_MISSIONS);

  const data: WorkspaceData = live
    ? liveData
    : { checks: DEMO_CHECKS, missions: demoMissions, rails: DEMO_RAILS, corridors: DEMO_CORRIDORS, loading: false };
  const rates = live ? liveRates : {};

  const [view, setView] = useState<View>({ name: "inbox" });
  const [palette, setPalette] = useState(false);
  const [newMission, setNewMission] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);

  const go = useCallback((next: View) => {
    setView(next);
    setNavOpen(false);
    main.current?.scrollTo({ top: 0 });
  }, []);

  // ⌘K / Ctrl+K. On the landing page only react while the demo window is on screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey))) return;
      if (!live) {
        const r = root.current?.getBoundingClientRect();
        if (!r || r.bottom < 80 || r.top > window.innerHeight - 80) return;
      }
      e.preventDefault();
      setPalette((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [live]);

  // In the landing demo the overlays live inside the window, so bring the whole window on screen first.
  useEffect(() => {
    if (!live && (palette || newMission)) root.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [live, palette, newMission]);

  function pick(a: PaletteAction) {
    setPalette(false);
    if (a.kind === "check") go({ name: "check", id: a.id });
    else if (a.kind === "view") go({ name: a.view });
    else if (a.kind === "new-mission") setNewMission(true);
    else window.location.href = a.href;
  }

  async function createMission(input: NewMissionInput): Promise<{ id: string } | { error: string }> {
    const host = new URL(input.targetUrl).hostname.replace(/^www\./, "");
    const title = `Check ${host} in ${input.market.city}`;
    if (!live) {
      const id = SEEDED[input.market.code] ?? "msn-br-01";
      setDemoMissions((prev) => [
        {
          id,
          title,
          market: input.market,
          targetUrl: input.targetUrl,
          rewardUsdt: input.rewardUsdt,
          localAmount: input.market.demoAmount.split(".")[0],
          code: "CQ-NEW1-0000",
          checks: 0,
          expires: "in 1 d",
        },
        ...prev,
      ]);
      return { id };
    }
    try {
      const res = await fetch("/api/missions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          builderName: "CorridorQA workspace",
          builderHandle: "@t1dem",
          targetUrl: input.targetUrl,
          corridor: input.market.symbol,
          checklistPrompt: input.whatToCheck,
          rewardUsdt: input.rewardUsdt,
        }),
      });
      const json = (await res.json()) as { mission?: { id: string }; error?: string };
      if (!res.ok || !json.mission) return { error: json.error?.startsWith("[") ? "Check the fields and try again." : (json.error ?? "Couldn't create the mission.") };
      void reloadMissions();
      go({ name: "missions" });
      return { id: json.mission.id };
    } catch {
      return { error: "Network error. Try again." };
    }
  }

  const reviewCount = data.checks.filter((c) => c.status === "review").length;
  const sideMarkets = Array.from(new Set(data.missions.map((m) => m.market.symbol))).map((s) => MARKETS[s]);
  const current = view.name === "check" ? data.checks.find((c) => c.id === view.id) : undefined;
  const marketFilter = view.name === "inbox" && view.market ? Object.values(MARKETS).find((m) => m.code === view.market) : undefined;

  return (
    <div className={`ws ws-${mode}${navOpen ? " nav-open" : ""}`} ref={root}>
      <aside className="ws-side" aria-label="Workspace">
        <div className="ws-brand">
          <Link href="/" className="ws-brand-link">
            <BrandMark size={17} />
            CorridorQA
          </Link>
          <button type="button" className="icon-btn ws-nav-close" onClick={() => setNavOpen(false)} aria-label="Close menu">
            <IconSidebar size={15} />
          </button>
        </div>

        <button type="button" className="ws-search" onClick={() => setPalette(true)}>
          <IconSearch size={14} />
          Search
          <span className="kbds">
            <kbd>⌘</kbd>
            <kbd>K</kbd>
          </span>
        </button>

        <nav className="ws-nav">
          <button type="button" className={`ws-link${view.name === "inbox" || view.name === "check" ? " active" : ""}`} onClick={() => go({ name: "inbox" })}>
            <IconInbox size={15} />
            Inbox
            {reviewCount > 0 && <span className="count">{reviewCount}</span>}
          </button>
          <button type="button" className={`ws-link${view.name === "missions" ? " active" : ""}`} onClick={() => go({ name: "missions" })}>
            <IconTarget size={15} />
            Missions
          </button>
          <button type="button" className={`ws-link${view.name === "settings" ? " active" : ""}`} onClick={() => go({ name: "settings" })}>
            <IconGear size={15} />
            Settings
          </button>
        </nav>

        {sideMarkets.length > 0 && (
          <div className="ws-markets">
            <div className="ws-label">Markets</div>
            {sideMarkets.map((m) => (
              <button
                type="button"
                key={m.code}
                className={`ws-link ws-market${marketFilter?.code === m.code ? " active" : ""}`}
                onClick={() => go({ name: "inbox", market: m.code })}
              >
                <MarketChip market={m} />
                {m.city}
                <span className={`dot dot-${marketTone(data.checks, m.code)}`} />
              </button>
            ))}
          </div>
        )}

        <div className="ws-spacer" />

        {live && (
          <div className="ws-out">
            <Link href="/">Home</Link>
            <Link href="/try">Try it</Link>
            <Link href="/proof">Audit sheet</Link>
          </div>
        )}

        <div className="ws-user">
          <span className="avatar" aria-hidden>
            t1
          </span>
          <span className="ws-user-name">
            t1dem <sup>{live ? "Live" : "Demo"}</sup>
          </span>
          <button type="button" className="icon-btn" onClick={() => go({ name: "settings" })} aria-label="Settings">
            <IconGear size={15} />
          </button>
        </div>
      </aside>

      <div className="ws-scrim" onClick={() => setNavOpen(false)} aria-hidden />

      <main className="ws-main" ref={main}>
        <div className="ws-mobilebar">
          <button type="button" className="icon-btn" onClick={() => setNavOpen(true)} aria-label="Open menu">
            <IconSidebar size={16} />
          </button>
          <span className="ws-brand-link">
            <BrandMark size={15} /> CorridorQA
          </span>
          <button type="button" className="icon-btn" onClick={() => setPalette(true)} aria-label="Search">
            <IconSearch size={15} />
          </button>
        </div>

        {data.error && <div className="banner">{data.error}</div>}

        {view.name === "check" && current ? (
          <CheckDetail item={current} onBack={() => go({ name: "inbox" })} />
        ) : view.name === "missions" ? (
          <Missions missions={data.missions} loading={data.loading} onNew={() => setNewMission(true)} />
        ) : view.name === "settings" ? (
          <Settings rails={data.rails} corridors={data.corridors} />
        ) : (
          <Inbox
            checks={data.checks}
            marketFilter={marketFilter}
            onClearFilter={() => go({ name: "inbox" })}
            onOpen={(id) => go({ name: "check", id })}
            loading={data.loading}
            emptyHint={
              <>
                No checks yet. Send a tester link from <button type="button" className="link" onClick={() => go({ name: "missions" })}>Missions</button>, or run a scenario on{" "}
                <Link className="link" href="/try">/try</Link>.
              </>
            }
          />
        )}
      </main>

      {palette && <CommandPalette checks={data.checks} missions={data.missions} onClose={() => setPalette(false)} onPick={pick} />}
      {newMission && <NewMissionDialog onClose={() => setNewMission(false)} onCreate={createMission} rates={rates} demo={!live} />}
    </div>
  );
}
