import type { ReactNode } from "react";
import { SiteFooter, SiteNav } from "@/components/SiteNav";
import css from "./legal.module.css";

export const LEGAL_UPDATED = "4 December 2026";
export const CONTACT_URL = "https://github.com/t1dem/corridorqa/issues";

/** Terms and Privacy share one plain reading layout: title, date, then sections. */
export function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page">
      <SiteNav />
      <main className={css.legal}>
        <h1 className={css.h1}>{title}</h1>
        {/* Remove the draft line once a lawyer has reviewed the text. */}
        <p className={css.meta}>Last updated {LEGAL_UPDATED}. Draft, not yet reviewed by a lawyer.</p>
        <div className={css.body}>{children}</div>
      </main>
      <SiteFooter />
    </div>
  );
}
