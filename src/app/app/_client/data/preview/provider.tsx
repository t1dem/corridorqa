"use client";

import { useMemo, type ReactNode } from "react";
import { BackendProvider } from "../backend-core";
import { TesterBackendProvider } from "../tester-core";
import { getStore, useStoreUpkeep } from "./store";
import { createPreviewBackend } from "./client";
import { createPreviewTesterBackend } from "./tester";

export function PreviewBackendProvider({ onExit, children }: { onExit: () => void; children: ReactNode }) {
  // The store reads localStorage, so this only runs on the client.
  const store = useMemo(() => getStore(), []);
  const backend = useMemo(() => createPreviewBackend(store, onExit), [store, onExit]);
  const tester = useMemo(() => createPreviewTesterBackend(store), [store]);
  useStoreUpkeep(store);
  return (
    <BackendProvider value={backend}>
      <TesterBackendProvider value={tester}>{children}</TesterBackendProvider>
    </BackendProvider>
  );
}

/** Tester side only, for /t/[linkSecret] opened from a preview workspace. */
export function PreviewTesterProvider({ children }: { children: ReactNode }) {
  const store = useMemo(() => getStore(), []);
  const tester = useMemo(() => createPreviewTesterBackend(store), [store]);
  useStoreUpkeep(store);
  return <TesterBackendProvider value={tester}>{children}</TesterBackendProvider>;
}
