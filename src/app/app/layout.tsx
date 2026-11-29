import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Inter } from "next/font/google";
import { ClientShell } from "./_client/shell/shell";

export const metadata: Metadata = {
  title: "CorridorQA · Client workspace",
  description: "Post a link, get a screen recording from a tester's phone in another country, and pay them in local currency.",
};

// The workspace reads in Inter (tight, even rhythm for dense lists); the landing keeps its own fonts.
const inter = Inter({ subsets: ["latin"], variable: "--font-app", display: "swap" });

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className={inter.variable} style={{ display: "contents" }}>
      <ClientShell>{children}</ClientShell>
    </div>
  );
}
