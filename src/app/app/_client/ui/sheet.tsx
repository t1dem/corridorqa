"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { IconClose } from "@/components/icons";
import { cx } from "./ui";
import css from "./sheet.module.css";

/**
 * A panel of options: a popover under its trigger on desktop, a bottom sheet on phones (same markup,
 * the CSS switches). Escape or a click outside closes it and focus returns to the trigger.
 */
export function Sheet({ open, onClose, title, trigger, children, footer, align = "end" }: {
  open: boolean;
  onClose(): void;
  title: string;
  /** The button that opens it; rendered here so the popover can anchor to it. */
  trigger: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  align?: "start" | "end";
}) {
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    }
    function onPointer(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) onClose();
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      opener?.focus();
    };
  }, [open, onClose]);

  return (
    <div className={css.anchor} ref={root}>
      {trigger}
      {open ? (
        <>
          <div className={css.backdrop} aria-hidden onClick={onClose} />
          <div ref={panel} className={cx(css.panel, align === "start" && css.panelStart)} role="dialog"
            aria-modal="false" aria-labelledby={titleId} tabIndex={-1}>
            <div className={css.head}>
              <h2 id={titleId} className={css.title}>{title}</h2>
              <button type="button" className={css.close} onClick={onClose} aria-label="Close">
                <IconClose size={16} />
              </button>
            </div>
            <div className={css.body}>{children}</div>
            {footer ? <div className={css.footer}>{footer}</div> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** A labelled group of options inside a sheet. */
export function SheetGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset className={css.group}>
      <legend className={css.groupLabel}>{label}</legend>
      <div className={css.groupOptions}>{children}</div>
    </fieldset>
  );
}
