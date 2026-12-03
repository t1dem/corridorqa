import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppProviders } from "@/components/providers/AppProviders";
import { ShellErrorBoundary } from "./_client/shell/error-boundary";
import { ClientShell } from "./_client/shell/shell";

export const metadata: Metadata = {
  title: "CorridorQA",
  description: "Post a link, get a screen recording from a tester's phone in another country, and pay them in local currency.",
};

// Geist and JetBrains Mono come from the root layout (--font-sans, --font-mono); the workspace adds no fonts of its own.
export default function AppLayout({ children }: { children: ReactNode }) {
  return <ShellErrorBoundary><AppProviders><ClientShell>{children}</ClientShell></AppProviders></ShellErrorBoundary>;
}
