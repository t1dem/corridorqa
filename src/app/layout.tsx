import type { Metadata } from "next";
import Link from "next/link";
import { getActiveAttributionTag } from "@/lib/celo-config";
import "./globals.css";

export const metadata: Metadata = {
  title: "CorridorQA — Autonomous Geo-QA & Local-Currency Settlement on Celo",
  description:
    "AI agent hiring live mobile testers across Brazil, Nigeria, Indonesia, and Colombia — enforcing Altana onchain spend caps and settling atomically via Textile FX.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const tag = getActiveAttributionTag();

  return (
    <html lang="en">
      <body>
        <div className="container">
          <header className="nav">
            <Link href="/" className="brand" style={{ textDecoration: "none", color: "inherit" }}>
              <div className="brand-mark">CQ</div>
              <div>
                <div style={{ fontWeight: 800, fontSize: 16 }}>CorridorQA</div>
                <div className="muted" style={{ fontSize: 12 }}>
                  Celo Mainnet · Textile FX + Altana Smart Wallets
                </div>
              </div>
            </Link>

            <nav className="nav-links">
              <Link href="/">Mission Control</Link>
              <Link href="/proof">Judge Proof (/proof)</Link>
              <a
                href="https://github.com/t1dem/corridorqa"
                target="_blank"
                rel="noreferrer"
              >
                GitHub
              </a>
              <span className="pill pill-ok mono">{tag}</span>
            </nav>
          </header>

          {children}
        </div>
      </body>
    </html>
  );
}
