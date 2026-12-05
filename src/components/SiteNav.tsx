import Link from "next/link";
import { BrandMark } from "./icons";

const REPO_URL = "https://github.com/t1dem/corridorqa";

export function SiteNav() {
  return (
    <header className="nav">
      <div className="nav-blur" aria-hidden="true" />
      <div className="nav-in">
        <Link href="/" className="nav-brand">
          <BrandMark size={19} />
          CorridorQA
        </Link>
        <nav className="nav-links" aria-label="Primary">
          <Link href="/app?demo">Try the demo</Link>
          <Link href="/app" className="btn btn-action btn-sm">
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
        <span className="foot-links">
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
        </span>
      </div>
    </footer>
  );
}
