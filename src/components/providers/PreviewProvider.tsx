"use client";

import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode,
} from "react";

const PREVIEW_FLAG = "corridorqa.preview";
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type PreviewMode = {
  preview: boolean | null;
  enterPreview(): void;
  exitPreview(): void;
};

const PreviewContext = createContext<PreviewMode | null>(null);

function isDemoUrl(url: URL) {
  return url.pathname.startsWith("/app") && url.searchParams.has("demo");
}

function readPreview() {
  try {
    if (window.localStorage.getItem(PREVIEW_FLAG) === "1") return true;
  } catch {
    // Storage can be blocked; the in-memory choice below still keeps this tab in preview.
  }
  return isDemoUrl(new URL(window.location.href));
}

/**
 * The mode is read in a layout effect so /app?demo is known before the auth effects below it run.
 * The server render stays `null`, so hydration still matches the pending shell.
 */
export function PreviewProvider({ children }: { children: ReactNode }) {
  const [preview, setPreview] = useState<boolean | null>(null);

  useClientLayoutEffect(() => {
    const url = new URL(window.location.href);
    let initial = readPreview();
    if (isDemoUrl(url)) {
      url.searchParams.delete("demo");
      window.history.replaceState(null, "", url);
      try {
        window.localStorage.setItem(PREVIEW_FLAG, "1");
      } catch {
        // The in-memory state below is enough for browsers that block storage.
      }
      initial = true;
    }
    // Strict Mode can replay setup after the demo parameter has been consumed.
    setPreview((current) => current ?? initial);

    const onStorage = () => setPreview(readPreview());
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const enterPreview = useCallback(() => {
    try {
      window.localStorage.setItem(PREVIEW_FLAG, "1");
    } catch {
      // The in-memory state below is enough for browsers that block storage.
    }
    setPreview(true);
  }, []);

  const exitPreview = useCallback(() => {
    try {
      window.localStorage.removeItem(PREVIEW_FLAG);
    } catch {
      // The in-memory state below still leaves preview in this tab.
    }
    setPreview(false);
  }, []);

  const value = useMemo(() => ({ preview, enterPreview, exitPreview }), [preview, enterPreview, exitPreview]);
  return <PreviewContext.Provider value={value}>{children}</PreviewContext.Provider>;
}

export function usePreviewMode() {
  const mode = useContext(PreviewContext);
  if (!mode) throw new Error("usePreviewMode must be used within AppProviders.");
  return mode;
}
