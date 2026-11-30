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
