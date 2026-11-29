"use client";

import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { IconBack, IconCheck, IconDown } from "@/components/icons";
import { errorMessage, type Tone } from "../data/format";
import base from "./base.module.css";
import form from "./form.module.css";
import page from "./page.module.css";

/** Shared workspace classes. Split by topic on disk, used as one map so screens just write `s.btn`. */
export const s: Record<string, string> = { ...base, ...form, ...page };

export function cx(...names: (string | false | null | undefined)[]) {
  return names.filter(Boolean).join(" ");
}

export function toneClass(tone: Tone) {
  return s[`tone_${tone}`];
}

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";
export type ButtonSize = "small" | "medium" | "large";

const VARIANT: Record<ButtonVariant, string | undefined> = {
  primary: base.btnPrimary, secondary: undefined, quiet: base.btnQuiet, danger: base.btnDanger,
};
const SIZE: Record<ButtonSize, string | undefined> = { small: base.btnSmall, medium: undefined, large: base.btnLarge };

/** Class list for anything that looks like a button (links included). Medium is 36 px, 44 px on touch screens. */
export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "medium", className?: string) {
  return cx(base.btn, VARIANT[variant], SIZE[size], className);
}

export function Button({ variant, size, className, type = "button", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  return <button type={type} className={buttonClass(variant, size, className)} {...rest} />;
}

/** A selectable filter chip. Reads as a toggle to assistive tech. */
export function Chip({ selected, className, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> & { selected: boolean }) {
  return (
    <button type="button" aria-pressed={selected} className={cx(form.chip, selected && form.chipOn, className)} {...rest}>
      {children}
    </button>
  );
}

/** One plain sentence about where something stands; amber only when it needs the reader. */
export function StateLine({ tone = "neutral", children, aside, className }: {
  tone?: Tone;
  children: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <p className={cx(base.stateLine, toneClass(tone), className)}>
      <span>{children}</span>
      {aside ? <span className={base.stateAside}>{aside}</span> : null}
    </p>
  );
}

/** "Back to the list" above a page title: a chevron and the name of the place it goes to. */
export function BackLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return <Link href={href} className={cx(base.backLink, className)}><IconBack size={16} strokeWidth={2} />{children}</Link>;
}

/** A block of the exact size of what replaces it, so the page doesn't move when data arrives. */
export function Skeleton({ width, height, radius, className }: {
  width?: CSSProperties["width"];
  height: CSSProperties["height"];
  radius?: CSSProperties["borderRadius"];
  className?: string;
}) {
  return <span aria-hidden className={cx(base.skeleton, className)} style={{ width, height, borderRadius: radius }} />;
}

export function StatusText({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={cx(s.status, toneClass(tone))}>{children}</span>;
}

export function Field({ label, hint, htmlFor, className, children }: {
  label: string;
  hint?: ReactNode;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cx(s.field, className)}>
      <label className={s.label} htmlFor={htmlFor}>{label}</label>
      {children}
      {hint ? <div className={s.hint}>{hint}</div> : null}
    </div>
  );
}

type ChoiceProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "title"> & {
  type?: "radio" | "checkbox";
  title: ReactNode;
  text?: ReactNode;
  extra?: ReactNode;
};

export function Choice({ type = "radio", title, text, extra, ...input }: ChoiceProps) {
  return (
    <label className={s.choice}>
      <input type={type} {...input} />
      <span className={cx(s.choiceTick, type === "checkbox" && s.choiceTickSquare)}>
        <IconCheck size={13} strokeWidth={2.6} />
      </span>
      <span className={s.choiceTitle}>{title}</span>
      {text ? <span className={s.choiceText}>{text}</span> : null}
      {extra}
    </label>
  );
}

export function Segmented<Value extends string>({ label, value, options, onChange }: {
  label: string;
  value: Value;
  options: readonly { value: NoInfer<Value>; label: string }[];
  onChange(value: NoInfer<Value>): void;
}) {
  return (
    <div className={s.segmented} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className={cx(s.segment, option.value === value && s.segmentActive)}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Linear-style status glyph: empty ring = waiting, part-filled = moving, filled = finished. */
export type StatusKind = "open" | "progress" | "review" | "attention" | "done" | "closed";

export function StatusIcon({ kind }: { kind: StatusKind }) {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden className={cx(s.statusIcon, s[`statusIcon_${kind}`])}>
      {kind === "done" || kind === "closed" ? (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d={kind === "done" ? "m5.2 8.2 1.9 1.9 3.8-4" : "m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4"} fill="none"
            stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {kind === "progress" ? <path d="M8 4.25a3.75 3.75 0 0 1 0 7.5z" fill="currentColor" /> : null}
          {kind === "review" || kind === "attention" ? <path d="M8 4.25a3.75 3.75 0 1 1-3.75 3.75H8z" fill="currentColor" /> : null}
        </>
      )}
    </svg>
  );
}

export type DropdownOption<Value extends string> = { value: Value; label: string; icon?: ReactNode };

/** Select with our own menu instead of the OS popup. Keyboard: arrows move, Enter picks, Escape closes. */
export function Dropdown<Value extends string>({ id, label, value, options, onChange, className }: {
  id?: string;
  label: string;
  value: Value;
  options: readonly DropdownOption<NoInfer<Value>>[];
  onChange(value: NoInfer<Value>): void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selected = options.find((option) => option.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  function show() {
    setActive(Math.max(0, options.findIndex((option) => option.value === value)));
    setOpen(true);
  }

  function pick(index: number) {
    const option = options[index];
    setOpen(false);
    if (option && option.value !== value) onChange(option.value);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        show();
      }
      return;
    }
    if (event.key === "ArrowDown") setActive((index) => Math.min(options.length - 1, index + 1));
    else if (event.key === "ArrowUp") setActive((index) => Math.max(0, index - 1));
    else if (event.key === "Home") setActive(0);
    else if (event.key === "End") setActive(options.length - 1);
    else if (event.key === "Enter" || event.key === " ") pick(active);
    else if (event.key === "Escape" || event.key === "Tab") {
      setOpen(false);
      return;
    } else return;
    event.preventDefault();
  }

  return (
    <div className={cx(s.dropdown, className)} ref={ref}>
      <button id={id} type="button" className={s.dropdownTrigger} role="combobox" aria-label={label}
        aria-expanded={open} aria-haspopup="listbox" aria-controls={listId}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKeyDown}>
        {selected?.icon ? <span className={s.dropdownIcon}>{selected.icon}</span> : null}
        <span className={s.dropdownValue}>{selected?.label}</span>
        <IconDown size={16} className={s.dropdownChevron} />
      </button>
      {open ? (
        <ul id={listId} className={s.dropdownList} role="listbox" aria-label={label}>
          {options.map((option, index) => (
            <li key={option.value} id={`${listId}-${index}`} role="option" aria-selected={option.value === value}
              className={cx(s.dropdownOption, index === active && s.dropdownOptionActive)}
              onPointerEnter={() => setActive(index)} onPointerDown={(event) => event.preventDefault()}
              onClick={() => pick(index)}>
              {option.icon ? <span className={s.dropdownIcon}>{option.icon}</span> : null}
              <span className={s.dropdownValue}>{option.label}</span>
              {option.value === value ? <IconCheck size={15} strokeWidth={2.2} className={s.dropdownCheck} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Runs an async action, tracks pending state, keeps its error message, and reports success. */
export function useAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (action: () => Promise<unknown>) => {
    setPending(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (failure) {
      setError(errorMessage(failure));
      return false;
    } finally {
      setPending(false);
    }
  }, []);

  return { pending, error, setError, run };
}

/** A page that has nothing to show but a reason: error, not found, a workspace that didn't open. */
export function PageState({ title, children, actions }: { title: string; children: ReactNode; actions: ReactNode }) {
  return (
    <div className={s.pageState}>
      <h1>{title}</h1>
      <p>{children}</p>
      <div className={s.pageStateActions}>{actions}</div>
    </div>
  );
}
