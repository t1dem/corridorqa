"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useScrollLock } from "../ui/use-scroll-lock";
import { cx } from "../ui/ui";
import css from "./filter-menu.module.css";

export const tone = { ok: css.ok, wait: css.wait, bad: css.bad };

const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

function focusableIn(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
}

function inertSiblings(start: HTMLElement) {
  const restore: (() => void)[] = [];
  let node: HTMLElement | null = start;
  while (node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node || !(sibling instanceof HTMLElement) || sibling.inert) continue;
      sibling.inert = true;
      const element = sibling;
      restore.push(() => { element.inert = false; });
    }
    node = node.parentElement;
  }
  return () => {
    for (const undo of restore.reverse()) undo();
  };
}

export function Icon({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
  );
}

/**
 * An icon button that stays lit while a filter is on, and a panel under it (a bottom sheet on phones).
 * Choosing a row applies at once and keeps the panel open; Escape or a click outside closes it.
 */
export function FilterMenu({ active, onClear, children }: { active: boolean; onClear(): void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useScrollLock(open && sheet);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => setSheet(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        return;
      }
      if (!sheet || event.key !== "Tab") return;
      const element = panel.current;
      if (!element) return;
      const items = focusableIn(element);
      const first = items[0];
      const last = items[items.length - 1];
      if (!first) {
        event.preventDefault();
        element.focus();
      } else if (!element.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (document.activeElement === element) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    function onPointer(event: PointerEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    let restoreInert: (() => void) | undefined;
    if (sheet) {
      if (box.current) restoreInert = inertSiblings(box.current);
      const element = panel.current;
      const first = element ? focusableIn(element)[0] : undefined;
      if (first) first.focus();
      else element?.focus();
    }
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      restoreInert?.();
      if (sheet) trigger.current?.focus();
    };
  }, [open, sheet]);

  return (
    <div className={css.box} ref={box}>
      <button ref={trigger} type="button" className={cx(css.trigger, (open || active) && css.triggerOn)} aria-label="Filter"
        aria-expanded={open} aria-haspopup={sheet ? "dialog" : undefined} onClick={() => setOpen((value) => !value)}>
        <Icon size={16}><path d="M3 6h18M7 12h10M10 18h4" /></Icon>
      </button>
      {open ? (
        <>
          <div className={css.backdrop} aria-hidden onClick={() => setOpen(false)} />
          <div ref={panel} className={css.panel} role={sheet ? "dialog" : undefined} aria-modal={sheet || undefined}
            aria-label={sheet ? "Filter" : undefined} tabIndex={sheet ? -1 : undefined}>
            {children}
            {active ? (
              <div className={css.clear}>
                <button type="button" className={css.row} onClick={onClear}>Clear filters</button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

export function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={css.group} role="group" aria-label={label}>
      <p className={css.label}>{label}</p>
      {children}
    </div>
  );
}

/** One choice. `single` makes it one of a set (a radio); otherwise it toggles on its own (a checkbox). */
export function FilterRow({ checked, onClick, label, count, icon, tone: color, single }: {
  checked: boolean;
  onClick(): void;
  label: string;
  count?: number;
  icon?: ReactNode;
  tone?: string;
  single?: boolean;
}) {
  return (
    <button type="button" role={single ? "radio" : "checkbox"} aria-checked={checked}
      className={cx(css.row, checked && css.rowOn)} onClick={onClick}>
      {icon ? <span className={cx(css.rowIcon, color)}><Icon size={15}>{icon}</Icon></span> : null}
      <span className={css.rowLabel}>{label}</span>
      {count !== undefined ? <span className={css.count}>{count}</span> : null}
      <span className={css.check}>{checked ? <Icon size={14}><path d="M20 6 9 17l-5-5" /></Icon> : null}</span>
    </button>
  );
}
