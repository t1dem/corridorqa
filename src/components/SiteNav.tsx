import Link from "next/link";
import { BrandMark } from "./icons";
import { REPO_URL } from "./model";

/** Top bar for public pages only. /app renders its own full-height workspace without it. */
export function SiteNav({ minimal = false }: { minimal?: boolean }) {
  return (
    <header className="sitenav">
      <div className="sitenav-inner">
        <Link href="/" className="brand">
          <BrandMark size={18} />
          CorridorQA
        </Link>
        <nav className="sitenav-links" aria-label="Primary">
          {!minimal && (
            <Link href="/#how-it-works" className="hide-sm">
              How it works
            </Link>
          )}
          <Link href="/try">Try it</Link>
          <Link href="/proof" className="hide-sm">
            For judges
          </Link>
          <a href={REPO_URL} target="_blank" rel="noreferrer" className="hide-sm">
            GitHub
          </a>
          <Link href="/app" className="btn btn-quiet btn-nav">
            Open app
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="sitefoot">
      <div className="sitefoot-inner">
        <span>
          <BrandMark size={13} /> CorridorQA
        </span>
        <span className="muted">Celo Mainnet · Textile FX · Altana Smart Wallets</span>
        <a href={REPO_URL} target="_blank" rel="noreferrer">
          GitHub
        </a>
      </div>
    </footer>
  );
}
