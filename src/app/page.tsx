import Link from "next/link";
import { FxStrip } from "@/components/FxStrip";
import { SiteFooter, SiteNav } from "@/components/SiteNav";

const STEPS = [
  {
    n: "01",
    title: "Set a spend cap",
    body: "The agent pays from an Altana Smart Wallet on Celo that allows $2 per check and $10 a week. Even a tricked agent can't move more.",
  },
  {
    n: "02",
    title: "Get real phone proof",
    body: "A tester in São Paulo, Lagos or Jakarta opens your link on their own phone and network, with a one-time code on screen.",
  },
  {
    n: "03",
    title: "Verify & settle locally",
    body: "The agent checks the code, the network and the screenshot, then swaps USD₮ on Textile FX and pays wBRL, cNGN or IDRX in one transaction.",
  },
];

export default function Home() {
  return (
    <div className="page">
      <SiteNav />

      <section className="hero">
        <p className="hero-eyebrow">Celo Mainnet · BRL · NGN · IDR · COP</p>
        <h1>Test your checkout on real phones worldwide.</h1>
        <p className="hero-sub">
          Send a link to real testers in Brazil, Nigeria or Indonesia. Our agent checks their screenshot for fakes and prompt injections, then pays them in
          local currency, inside your spend cap.
        </p>
        <div className="hero-cta">
          <Link href="/app" className="btn btn-ivory btn-lg">
            Open workspace
          </Link>
        </div>
      </section>

      <div className="showcase">
        <FxStrip />
      </div>

      <section className="how" id="how-it-works">
        <h2>From one URL to a paid local tester.</h2>
        <ol className="how-grid">
          {STEPS.map((s) => (
            <li key={s.n}>
              <span className="how-n mono">{s.n}</span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>
        <div className="how-cta">
          <Link href="/app" className="btn btn-ivory">
            Open workspace
          </Link>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}
