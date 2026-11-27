import Link from "next/link";
import { Horizon } from "@/components/Horizon";
import { SiteFooter, SiteNav } from "@/components/SiteNav";
import WorkspaceShell from "@/components/WorkspaceShell";

const STEPS = [
  {
    title: "Post a check, cap the spend",
    body: "Paste a link, pick a country and a reward. The Altana wallet allows $2 a check and $10 a week, so even a tricked agent can't overspend.",
  },
  {
    title: "A local tester opens it",
    body: "They get a one-time code, open your site on their own phone and network, and upload a screenshot with the code on screen.",
  },
  {
    title: "Verified, paid in one transaction",
    body: "CorridorQA checks the code, the network and the screenshot, swaps USD₮ on Textile FX and pays wBRL, cNGN or IDRX in one tx.",
  },
];

export default function Home() {
  return (
    <div className="public">
      <SiteNav />

      <section className="hero">
        <h1>
          Real-phone QA,
          <br />
          paid in local currency.
        </h1>
        <p className="hero-lede">
          CorridorQA hires local testers on live phones in Brazil, Nigeria, and Indonesia. It verifies the screenshot, blocks prompt injections, and settles in
          local stablecoins under an Altana spend cap.
        </p>
        <div className="hero-actions">
          <Link href="/app" className="btn btn-white btn-lg">
            Open app
          </Link>
          <Link href="/try" className="btn btn-quiet btn-lg">
            Try it live
          </Link>
        </div>
        <p className="hero-meta">
          Built for Celo Agents Open for Business ·{" "}
          <Link href="/proof" className="ulink">
            For judges →
          </Link>{" "}
          ·{" "}
          <Link href="/try" className="ulink">
            Try it live →
          </Link>
        </p>
      </section>

      <section className="stage" aria-label="Interactive demo">
        <Horizon />
        <div className="stage-window">
          <WorkspaceShell mode="demo" />
        </div>
      </section>

      <section className="how" id="how-it-works">
        <h2>
          One check, <span className="dim">from broken checkout to paid.</span>
        </h2>
        <ol className="how-steps">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <span className="how-n">{i + 1}</span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>

        <div className="cta-bar">
          <div>
            <b>See it on live data.</b>
            <span className="muted"> The app, the attack sandbox and the onchain audit all read Celo Mainnet.</span>
          </div>
          <div className="cta-actions">
            <Link href="/app" className="btn btn-white">
              Open app
            </Link>
            <Link href="/try" className="btn btn-quiet">
              Try it live
            </Link>
            <Link href="/proof" className="btn btn-ghost">
              For judges →
            </Link>
          </div>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}
