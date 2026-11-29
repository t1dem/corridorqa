import Link from "next/link";
import { BrandMark } from "./icons";
import { REPO_URL } from "./model";

export function SiteNav() {
  return (
    <header className="nav">
      <div className="nav-in">
        <Link href="/" className="nav-brand">
          <BrandMark size={19} />
          CorridorQA
        </Link>
        <nav className="nav-links" aria-label="Primary">
          <Link href="/#how-it-works" className="hide-sm">
            How it works
          </Link>
          <Link href="/app" className="btn btn-ivory btn-sm">
            Open app
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="foot">
      <div className="foot-in">
        <span className="foot-brand">
          <BrandMark size={14} /> CorridorQA
        </span>
        <span className="dim">Celo Mainnet · Textile FX · Altana Smart Wallets</span>
        <span className="foot-links">
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
        </span>
      </div>
    </footer>
  );
}
