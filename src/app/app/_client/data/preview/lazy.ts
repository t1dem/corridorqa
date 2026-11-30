import { useEffect, useState } from "react";

type PreviewModule = typeof import("./provider");

let previewModuleRequest: Promise<PreviewModule> | null = null;

function loadPreviewModule() {
  previewModuleRequest ??= import("./provider");
  return previewModuleRequest;
}

function usePreviewModule(enabled: boolean) {
  const [module, setModule] = useState<PreviewModule | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void loadPreviewModule().then((loaded) => { if (active) setModule(loaded); });
    return () => { active = false; };
  }, [enabled]);
  return module;
}

export function usePreviewBackendProvider(enabled: boolean) {
  return usePreviewModule(enabled)?.PreviewBackendProvider ?? null;
}

export function usePreviewTesterProvider(enabled: boolean) {
  return usePreviewModule(enabled)?.PreviewTesterProvider ?? null;
}

/** For a fresh demo with nothing saved: loads the preview store (seeded) and reports whether it owns this link. */
export function usePreviewSeedLink(enabled: boolean, linkSecret: string) {
  const [found, setFound] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void import("./store").then(({ getStore }) => {
      if (active) setFound(getStore().get().tasks.some((task) => task.linkSecret === linkSecret));
    });
    return () => { active = false; };
  }, [enabled, linkSecret]);
  return enabled ? found : null;
}
