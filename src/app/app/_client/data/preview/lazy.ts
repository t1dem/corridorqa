import { useEffect, useState } from "react";

type PreviewModule = typeof import("./provider");
type LoadResult<T> = { value: T; error?: never } | { value?: never; error: Error };

let previewModuleRequest: Promise<PreviewModule> | null = null;

function loadPreviewModule() {
  previewModuleRequest ??= import("./provider").catch((error: unknown) => {
    previewModuleRequest = null;
    throw error;
  });
  return previewModuleRequest;
}

function usePreviewChunk<T>(enabled: boolean, load: () => Promise<T>) {
  const [result, setResult] = useState<LoadResult<T>>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void load().then(
      (value) => { if (active) setResult({ value }); },
      (error: unknown) => {
        if (active) setResult({ error: error instanceof Error ? error : new Error(String(error)) });
      },
    );
    return () => { active = false; };
  }, [enabled, load]);
  return enabled ? result : undefined;
}

export function usePreviewBackendProvider(enabled: boolean) {
  const result = usePreviewChunk(enabled, loadPreviewModule);
  return { Provider: result?.value?.PreviewBackendProvider, error: result?.error };
}

export function usePreviewTesterProvider(enabled: boolean) {
  const result = usePreviewChunk(enabled, loadPreviewModule);
  return { Provider: result?.value?.PreviewTesterProvider, error: result?.error };
}

function loadPreviewStore() {
  return import("./store").then(({ getStore }) => getStore());
}

/** For a fresh demo with nothing saved: loads the preview store (seeded) and reports whether it owns this link. */
export function usePreviewSeedLink(enabled: boolean, linkSecret: string) {
  const result = usePreviewChunk(enabled, loadPreviewStore);
  return {
    found: result?.value?.get().tasks.some((task) => task.linkSecret === linkSecret) ?? null,
    error: result?.error,
  };
}

export function retryPreviewLoad() {
  // A full reload can pick up new chunk URLs after a deploy.
  window.location.reload();
}
