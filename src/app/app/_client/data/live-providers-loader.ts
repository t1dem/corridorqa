"use client";

import { useEffect, useState } from "react";

type LiveProvidersModule = typeof import("./live-providers");
type LoadResult<T> = { value: T; error?: never } | { value?: never; error: Error };

let liveProvidersRequest: Promise<LiveProvidersModule> | null = null;

function loadLiveProviders() {
  liveProvidersRequest ??= import("./live-providers").catch((error: unknown) => {
    liveProvidersRequest = null;
    throw error;
  });
  return liveProvidersRequest;
}

/** Loads the Convex-backed workspace chunk only when a screen actually needs live data. */
export function useLiveProviders(enabled: boolean) {
  const [result, setResult] = useState<LoadResult<LiveProvidersModule>>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void loadLiveProviders().then(
      (value) => { if (active) setResult({ value }); },
      (error: unknown) => {
        if (active) setResult({ error: error instanceof Error ? error : new Error(String(error)) });
      },
    );
    return () => { active = false; };
  }, [enabled]);
  return enabled ? result : undefined;
}
