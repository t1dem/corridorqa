import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import Link from "next/link";
import { REPO_SLUG, getActiveAttributionTag } from "@/lib/celo-config";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap" });

export const metadata: Metadata = {
  title: "CorridorQA — Geo-QA on live phones, settled in local currency on Celo",
  description:
    "AI hires real humans on live phones and settles in their local currency under onchain Altana caps. Textile FX corridors on Celo Mainnet.",
};

export const viewport: Viewport = {
  themeColor: "#09090b",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const tag = getActiveAttributionTag();

  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body>
        <header className="topbar">
          <div className="wrap topbar-inner">
            <Link href="/" className="brand">
              <span className="brand-mark" aria-hidden>
                <span />
              </span>
              CorridorQA
            </Link>
            <nav className="topnav" aria-label="Primary">
              <Link href="/">
                Mission <span className="hide-sm">Control</span>
              </Link>
              <Link href="/proof">Audit</Link>
              <a href={`https://github.com/${REPO_SLUG}`} target="_blank" rel="noreferrer">
                GitHub
              </a>
            </nav>
            <span className="topbar-tag" title="ERC-8021 attribution tag">
              {tag}
            </span>
          </div>
        </header>

        <main className="wrap page">{children}</main>

        <footer className="footer">
          <div className="wrap footer-inner">
            <span>Celo Mainnet · chain 42220</span>
            <span>Textile FX corridors · Altana Smart Wallets</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
