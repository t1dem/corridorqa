"use client";

import type { ReactNode } from "react";
import { ConvexSession } from "@/components/providers/ConvexSession";
import { LiveBackendProvider } from "./backend";
import { LiveTesterProvider } from "./tester-backend";

/** Convex and the two live backends arrive together only after Firebase says this is a signed-in workspace. */
export function LiveWorkspaceProviders({ children }: { children: ReactNode }) {
  return (
    <ConvexSession>
      <LiveBackendProvider>
        <LiveTesterProvider>{children}</LiveTesterProvider>
      </LiveBackendProvider>
    </ConvexSession>
  );
}

/** Public task links use Convex even for guests; inside the demo a real link explicitly asks for the live session. */
export function LiveTesterSession({ children, alwaysLive }: { children: ReactNode; alwaysLive?: boolean }) {
  return (
    <ConvexSession alwaysLive={alwaysLive}>
      <LiveTesterProvider>{children}</LiveTesterProvider>
    </ConvexSession>
  );
}
