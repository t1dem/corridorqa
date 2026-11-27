"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CheckStatus, Market, StepState } from "../model";
import { IconCheck, IconCopy, IconFail, IconOk, IconPending, IconWarn } from "../icons";

export function MarketChip({ market }: { market: Market }) {
  return (
    <span className={`mchip mchip-${market.code.toLowerCase()}`} aria-hidden>
      {market.code}
    </span>
  );
}

export function StatusIcon({ status, size = 16 }: { status: CheckStatus; size?: number }) {
  if (status === "paid") return <IconOk size={size} className="tone-ok" />;
  if (status === "blocked") return <IconFail size={size} className="tone-bad" />;
  if (status === "review") return <IconWarn size={size} className="tone-warn" />;
  return <IconPending size={size} className="tone-info" />;
}

export function StepIcon({ state, size = 15 }: { state: StepState; size?: number }) {
  if (state === "ok") return <IconOk size={size} className="tone-ok" />;
  if (state === "fail") return <IconFail size={size} className="tone-bad" />;
  if (state === "warn") return <IconWarn size={size} className="tone-warn" />;
  if (state === "pending") return <IconPending size={size} className="tone-info" />;
  return <IconPending size={size} className="tone-mute" />;
}

/** Copies text and flips to a check for 1.4 s. */
export function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = useCallback(async (text: string, key = text) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard can be blocked in iframes / insecure origins; the UI still confirms the intent.
    }
    setCopied(key);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 1400);
  }, []);
  return { copied, copy };
}

export function CopyButton({
  text,
  label,
  className = "btn btn-quiet",
}: {
  text: string | (() => string);
  label: string;
  className?: string;
}) {
  const { copied, copy } = useCopy();
  return (
    <button type="button" className={className} onClick={() => copy(typeof text === "function" ? text() : text, "x")}>
      {copied ? <IconCheck size={14} className="tone-ok" /> : <IconCopy size={14} />}
      {copied ? "Copied" : label}
    </button>
  );
}

export function testerUrl(id: string): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  return `${origin}/m/${id}`;
}
