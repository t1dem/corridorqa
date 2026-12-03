"use client";

import type { ReactNode } from "react";
import { cx } from "./ui";
import css from "./settings.module.css";

/** Class for a text input that sits in a setting row. */
export const settingInput = css.setInput;

export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={css.setGroup}>
      <h2 className={css.setGroupTitle}>{title}</h2>
      <div className={css.setPanel}>{children}</div>
    </section>
  );
}

/** Fields save silently; only a failed save says something, in place of the hint. */
export type SaveStatus = { error: string | null };

/** One row: what the setting is on the left, the control on the right. */
export function SettingRow({ icon, label, hint, htmlFor, status, children }: {
  icon?: ReactNode;
  label: string;
  hint?: ReactNode;
  htmlFor?: string;
  status?: SaveStatus;
  children: ReactNode;
}) {
  return (
    <div className={cx(css.setRow, !icon && css.setRowPlain)}>
      {icon ? <span className={css.setIcon} aria-hidden>{icon}</span> : null}
      <div className={css.setText}>
        <div className={css.setLabelLine}>
          {htmlFor ? <label className={css.setLabel} htmlFor={htmlFor}>{label}</label> : <span className={css.setLabel}>{label}</span>}
        </div>
        {status?.error ? <p className={css.setError} role="alert">{status.error}</p>
          : hint ? <p className={css.setHint}>{hint}</p> : null}
      </div>
      <div className={css.setControl}>{children}</div>
    </div>
  );
}
