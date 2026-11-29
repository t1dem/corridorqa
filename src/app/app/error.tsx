"use client";

import Link from "next/link";
import { errorMessage } from "./_client/data/format";
import { cx, s } from "./_client/ui/ui";

export default function WorkspaceError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className={cx(s.card, s.empty)}>
      <h1 className={s.h2}>This page didn’t load</h1>
      <p>{errorMessage(error)}</p>
      <div className={s.formActions}>
        <button type="button" className={cx(s.btn, s.btnPrimary)} onClick={retry}>Try again</button>
        <Link href="/app" className={s.btn}>Back to tasks</Link>
      </div>
    </div>
  );
}
