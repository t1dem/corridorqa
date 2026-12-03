"use client";

import Link from "next/link";
import { useCallback, useState, type ReactNode } from "react";
import { BrandMark } from "@/components/icons";
import { useAuth } from "@/components/providers/AppProviders";
import { usePreviewMode } from "@/components/providers/PreviewProvider";
import { NetworkProvider } from "../data/pending";
import { retryPreviewLoad, usePreviewSeedLink, usePreviewTesterProvider } from "../data/preview/lazy";
import WorkspaceErrorState from "../../error";
import { previewHasLinkSecret } from "../data/preview/link";
import { useTesterBackend, type ClaimAccess, type ClaimResult } from "../data/tester-core";
import { useLiveProviders } from "../data/live-providers-loader";
import { FlowSkeleton, TesterFlow } from "./flow/flow";
import { buttonClass, cx, s } from "../ui/ui";
import flowCss from "./flow/flow.module.css";
import css from "./link-task.module.css";

/** The guest's hold for this link is durable because the tester must be able to come back for the result and cash-out. */
function accessKey(linkSecret: string) {
  return `corridorqa.claim.${linkSecret}`;
}

type SavedAccess = ClaimAccess & { savedAt?: number };

function parseAccess(value: string | null): SavedAccess | undefined {
  try {
    const saved: unknown = JSON.parse(value ?? "null");
    if (saved && typeof saved === "object" && "claimId" in saved && typeof saved.claimId === "string") {
      return saved as SavedAccess;
    }
  } catch {
    // Corrupt storage is treated as no saved claim.
  }
  return undefined;
}

function readAccess(linkSecret: string): ClaimAccess | undefined {
  const key = accessKey(linkSecret);
  let local: SavedAccess | undefined;
  let session: SavedAccess | undefined;
  try {
    local = parseAccess(window.localStorage.getItem(key));
  } catch {
    // Blocked storage: the tester can still claim again.
  }
  try {
    session = parseAccess(window.sessionStorage.getItem(key));
  } catch {
    // Blocked storage: the tester can still claim again.
  }
  // A failed durable write can leave a previous claim in local storage.
  if (session && (!local || (session.savedAt ?? 0) > (local.savedAt ?? 0))) {
    try {
      window.localStorage.setItem(key, JSON.stringify(session));
    } catch {
      // Without durable storage the migrated hold still works in this tab.
    }
    return session;
  }
  return local;
}

function LinkNetwork({ children }: { children: ReactNode }) {
  const network = useTesterBackend().useNetwork();
  return <NetworkProvider value={network}>{children}</NetworkProvider>;
}

/**
 * /t/[linkSecret]: the page a client shares with a tester. It works without an account.
 * A link made in the preview workspace only exists in this browser, so it opens against the preview store.
 */
export function LinkTaskScreen({ linkSecret }: { linkSecret: string }) {
  const auth = useAuth();
  const { preview } = usePreviewMode();
  const savedLink = previewHasLinkSecret(linkSecret);
  const { found: seedLink, error: seedError } = usePreviewSeedLink(preview === true && savedLink === null, linkSecret);
  const previewLink = savedLink ?? seedLink;
  const usePreview = (preview === true && previewLink === true) || !auth.isConvexConfigured;
  const { Provider: PreviewTesterProvider, error: providerError } = usePreviewTesterProvider(preview !== null && usePreview);
  const deciding = preview === null || (preview === true && previewLink === null && auth.isConvexConfigured);
  const mode = deciding ? null : usePreview ? "preview" : "live";
  const liveProviders = useLiveProviders(mode === "live");

  let content;
  const previewError = seedError ?? providerError;
  if (previewError ?? liveProviders?.error) {
    content = <WorkspaceErrorState error={previewError ?? liveProviders?.error} retry={retryPreviewLoad} />;
  } else if (mode === null || (mode === "live" && (auth.loading || !liveProviders?.value))) {
    content = <main className={cx(s.main, css.linkMain)}><FlowSkeleton /></main>;
  } else if (mode === "preview") {
    content = PreviewTesterProvider
      ? <PreviewTesterProvider><LinkNetwork><LinkPage linkSecret={linkSecret} /></LinkNetwork></PreviewTesterProvider>
      : <main className={cx(s.main, css.linkMain)}><FlowSkeleton /></main>;
  } else {
    const LiveTesterSession = liveProviders!.value.LiveTesterSession;
    // AppProviders keeps Convex out of preview mode, so a real link opened in the demo brings its own session.
    content = (
      <LiveTesterSession alwaysLive={preview === true}>
        <LiveLinkGate><LinkNetwork><LinkPage linkSecret={linkSecret} /></LinkNetwork></LiveLinkGate>
      </LiveTesterSession>
    );
  }
  return <div className={s.root}>{content}</div>;
}

/** A signed-in tester's profile is created inside the live session; claiming before it exists would fail. */
function LiveLinkGate({ children }: { children: ReactNode }) {
  const auth = useAuth();
  if (auth.loading) return <main className={cx(s.main, css.linkMain)}><FlowSkeleton /></main>;
  return children;
}

function LinkPage({ linkSecret }: { linkSecret: string }) {
  const backend = useTesterBackend();
  const auth = useAuth();
  const [access, setAccess] = useState(() => readAccess(linkSecret));
  const task = backend.useTaskByLink(linkSecret, access);

  const onClaimed = useCallback((result: ClaimResult) => {
    const next: SavedAccess = { claimId: result.claimId, claimAccessToken: result.claimAccessToken, savedAt: Date.now() };
    const key = accessKey(linkSecret);
    const value = JSON.stringify(next);
    try {
      window.localStorage.setItem(key, value);
    } catch {
      try {
        window.sessionStorage.setItem(key, value);
      } catch {
        // The in-memory hold still works until this tab reloads.
      }
    }
    setAccess(next);
  }, [linkSecret]);

  const signedIn = backend.mode === "preview" || auth.firebaseUser !== null;
  const signInHref = `/app?next=${encodeURIComponent(`/t/${linkSecret}`)}`;

  return (
    <>
      {backend.mode === "preview" ? (
        <div className={css.previewBar}>
          <span>Preview<span className={css.wideOnly}>: this task lives in this browser’s sample workspace</span></span>
          <Link href="/app">Back to workspace</Link>
        </div>
      ) : null}
      <header className={css.header}>
        <div className={cx(css.headerInner, css.linkHeader)}>
          <Link href="/" className={s.brand}>
            <BrandMark size={20} />
            CorridorQA
          </Link>
          <Link href={signedIn ? "/app/tester/work" : signInHref} className={buttonClass("quiet", "small")}>
            {signedIn ? "Earnings" : "Sign in"}
          </Link>
        </div>
      </header>
      <main className={cx(s.main, css.linkMain)}>
        {task === undefined ? <FlowSkeleton /> : task === null ? (
          <div className={cx(flowCss.flow, flowCss.missing)}>
            <h1 className={flowCss.stepTitle}>This link doesn’t open a task</h1>
            <p>The task may have been removed, or the link was cut off. Ask the person who sent it for a new one.</p>
          </div>
        ) : (
          <TesterFlow task={task} access={{ kind: "link", linkSecret }} claimAccess={access} onClaimed={onClaimed} />
        )}
      </main>
    </>
  );
}
