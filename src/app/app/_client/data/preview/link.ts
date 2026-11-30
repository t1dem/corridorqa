const STORAGE_KEY = "corridorqa.preview.v1";

type PreviewLinkSource = () => readonly string[];

let previewLinkSource: PreviewLinkSource | null = null;

/** The loaded preview store registers itself so links made before the first persisted write still resolve. */
export function registerPreviewLinkSource(source: PreviewLinkSource) {
  previewLinkSource = source;
}

/** null: nothing is saved yet, so only the sample workspace (see usePreviewSeedLink) can answer. */
function storedHasLink(linkSecret: string): boolean | null {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null");
    if (parsed === null) return null;
    if (typeof parsed !== "object" || !("tasks" in parsed) || !Array.isArray(parsed.tasks)) return false;
    return parsed.tasks.some((task) => typeof task === "object" && task !== null &&
      "linkSecret" in task && task.linkSecret === linkSecret);
  } catch {
    return false;
  }
}

/* Kept free of the preview seed so a real /t link does not download the sample workspace. */
export function previewHasLinkSecret(linkSecret: string): boolean | null {
  return previewLinkSource?.().includes(linkSecret) ?? storedHasLink(linkSecret);
}
