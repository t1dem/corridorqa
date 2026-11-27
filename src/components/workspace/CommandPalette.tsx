"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CheckItem } from "../model";
import { BrandMark, IconArrow, IconGear, IconInbox, IconSearch, IconTarget } from "../icons";
import type { MissionView } from "./types";
import { MarketChip, StatusIcon } from "./ui";

export type PaletteAction =
  | { kind: "check"; id: string }
  | { kind: "view"; view: "inbox" | "missions" | "settings" }
  | { kind: "new-mission" }
  | { kind: "href"; href: string };

interface Entry {
  key: string;
  label: string;
  aside?: string;
  icon: React.ReactNode;
  action: PaletteAction;
}

export function CommandPalette({
  checks,
  missions,
  onClose,
  onPick,
}: {
  checks: CheckItem[];
  missions: MissionView[];
  onClose: () => void;
  onPick: (a: PaletteAction) => void;
}) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const entries = useMemo<Entry[]>(() => {
    const all: Entry[] = [
      ...checks.map((c) => ({
        key: c.id,
        label: c.headline,
        aside: c.market.city,
        icon: <StatusIcon status={c.status} />,
        action: { kind: "check", id: c.id } as PaletteAction,
      })),
      ...missions.map((m) => ({
        key: `m-${m.id}`,
        label: `Mission: ${m.title}`,
        aside: m.market.city,
        icon: <MarketChip market={m.market} />,
        action: { kind: "view", view: "missions" } as PaletteAction,
      })),
      { key: "p-inbox", label: "Inbox", aside: "Page", icon: <IconInbox />, action: { kind: "view", view: "inbox" } },
      { key: "p-missions", label: "Missions", aside: "Page", icon: <IconTarget />, action: { kind: "view", view: "missions" } },
      { key: "p-new", label: "New mission", aside: "Action", icon: <IconTarget />, action: { kind: "new-mission" } },
      { key: "p-settings", label: "Settings", aside: "Page", icon: <IconGear />, action: { kind: "view", view: "settings" } },
      { key: "p-try", label: "Try to trick CorridorQA", aside: "/try", icon: <IconArrow />, action: { kind: "href", href: "/try" } },
      { key: "p-proof", label: "Audit sheet for judges", aside: "/proof", icon: <IconArrow />, action: { kind: "href", href: "/proof" } },
    ];
    const needle = q.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((e) => `${e.label} ${e.aside ?? ""}`.toLowerCase().includes(needle));
  }, [checks, missions, q]);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => setActive(0), [q]);

  // Scroll only the list (scrollIntoView would also scroll the landing page under the demo window).
  useEffect(() => {
    const l = list.current;
    const el = l?.querySelector<HTMLElement>(`[data-i="${active}"]`);
    if (!l || !el) return;
    if (el.offsetTop < l.scrollTop) l.scrollTop = el.offsetTop - 6;
    else if (el.offsetTop + el.offsetHeight > l.scrollTop + l.clientHeight) l.scrollTop = el.offsetTop + el.offsetHeight - l.clientHeight + 6;
  }, [active]);

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(entries.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const entry = entries[active];
      if (entry) onPick(entry.action);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  return (
    <div className="overlay overlay-palette" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onKeyDown={onKey}>
        <div className="palette-search">
          <IconSearch size={16} />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Go to a check, mission or page" aria-label="Search" />
        </div>
        <ul className="palette-list" ref={list}>
          {entries.length === 0 && <li className="palette-empty">Nothing matches “{q}”.</li>}
          {entries.map((e, i) => (
            <li key={e.key}>
              <button
                type="button"
                data-i={i}
                className={`palette-item${i === active ? " active" : ""}`}
                onMouseMove={() => setActive(i)}
                onClick={() => onPick(e.action)}
              >
                <span className="palette-icon">{e.icon}</span>
                <span className="palette-label">{e.label}</span>
                {e.aside && <span className="palette-aside">{e.aside}</span>}
                {i === active && <kbd>↵</kbd>}
              </button>
            </li>
          ))}
        </ul>
        <footer className="palette-foot">
          <span className="palette-brand">
            <BrandMark size={13} /> CorridorQA
          </span>
          <span>
            Open <kbd>↵</kbd>
          </span>
          <span>
            Move <kbd>↑</kbd>
            <kbd>↓</kbd>
          </span>
          <span>
            Close <kbd>esc</kbd>
          </span>
        </footer>
      </div>
    </div>
  );
}
