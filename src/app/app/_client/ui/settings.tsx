"use client";

import type { ReactNode } from "react";
import { IconCheck } from "@/components/icons";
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

export type SaveStatus = { state: "idle" | "saving" | "saved"; error: string | null };

/** One row: what the setting is on the left, the control on the right. Save state shows next to the label. */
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
          <span className={cx(css.setStatus, status?.state === "saved" && css.setStatusOk)} role="status">
            {status?.state === "saving" ? "Saving…" : status?.state === "saved" ? <><IconCheck size={13} strokeWidth={2.4} />Saved</> : null}
          </span>
        </div>
        {status?.error ? <p className={css.setError} role="alert">{status.error}</p>
          : hint ? <p className={css.setHint}>{hint}</p> : null}
      </div>
      <div className={css.setControl}>{children}</div>
    </div>
  );
}
