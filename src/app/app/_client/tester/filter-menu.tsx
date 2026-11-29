"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "../ui/ui";
import css from "./filter-menu.module.css";

export const tone = { ok: css.ok, wait: css.wait, bad: css.bad };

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
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    function onPointer(event: PointerEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <div className={css.box} ref={box}>
      <button type="button" className={cx(css.trigger, (open || active) && css.triggerOn)} aria-label="Filter"
        aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <Icon size={16}><path d="M3 6h18M7 12h10M10 18h4" /></Icon>
      </button>
      {open ? (
        <>
          <div className={css.backdrop} aria-hidden onClick={() => setOpen(false)} />
          <div className={css.panel}>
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
