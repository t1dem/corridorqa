"use client";

import { useCallback, useSyncExternalStore } from "react";
import { cx } from "./ui";
import css from "./private-email.module.css";

/*
 * "Hide email" in Settings: a choice for this browser only, for screenshots and screen sharing. On until it's
 * turned off, so a demo or a first screenshot never shows the address. Every place that shows the address reads
 * it, and they all change together when it's switched.
 */
const KEY = "corridorqa.hideEmail";
const EVENT = "corridorqa:hide-email";

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

// Only "shown" is stored: no entry means hidden.
const read = () => window.localStorage.getItem(KEY) !== "0";

export function useHideEmail() {
  // Hidden on the server too, so the address never flashes before the browser reads the choice.
  const hidden = useSyncExternalStore(subscribe, read, () => true);
  const setHidden = useCallback((next: boolean) => {
    if (next) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, "0");
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [hidden, setHidden] as const;
}

/** The address, blurred past reading while "Hide email" is on. */
export function Email({ value, className }: { value: string; className?: string }) {
  const [hidden] = useHideEmail();
  return (
    <span className={cx(css.email, hidden && css.hidden, className)} title={hidden ? "Hidden. Turn it back on in Settings." : undefined}>
      {value}
    </span>
  );
}
