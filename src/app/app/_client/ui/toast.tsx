"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { cx } from "./ui";
import css from "./toast.module.css";

interface Toast { id: number; text: string; tone: "neutral" | "bad" }
type Show = (text: string, tone?: Toast["tone"]) => void;

const ToastContext = createContext<Show>(() => {});

/** One short message at the bottom of the screen; used when an optimistic change rolls back or finishes. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const show = useCallback<Show>((text, tone = "neutral") => setToast({ id: Date.now(), text, tone }), []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.tone === "bad" ? 6000 : 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const value = useMemo(() => show, [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className={css.region} role="status" aria-live="polite">
        {toast ? <div key={toast.id} className={cx(css.toast, toast.tone === "bad" && css.bad)}>{toast.text}</div> : null}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
