import Link from "next/link";
import { SampleVideo } from "@/app/app/_client/client/sample-video";
import { SiteFooter, SiteNav } from "@/components/SiteNav";

const STEPS = [
  {
    title: "Set a spend cap",
    body: "The agent pays from an Altana Smart Wallet on Celo that allows $2 per check and $10 a week. Even a tricked agent can't move more.",
  },
  {
    title: "Get real phone proof",
    body: "A tester in São Paulo, Lagos or Jakarta opens your link on their own phone and network, with a one-time code on screen.",
  },
  {
    title: "Verify & settle locally",
    body: "The agent checks the code, the network and the video, then swaps USD₮ on Textile FX and pays wBRL, cNGN or IDRX in one transaction.",
  },
];

export default function Home() {
  return (
    <div className="page">
      <SiteNav />

      <section className="hero">
        <div className="hero-text">
          <h1>Test your checkout on real phones worldwide.</h1>
          <p className="hero-sub">
            Send a link to real testers in Brazil, Nigeria or Indonesia. Our agent checks their recording for fakes and prompt injections, then pays them in
            local currency, inside your spend cap.
          </p>
          <div className="hero-cta">
            <Link href="/app" className="btn btn-action btn-lg">
              Open workspace
            </Link>
          </div>
        </div>
        <SampleVideo className="hero-video" />
      </section>

      <section className="how" id="how-it-works">
        <h2>From one URL to a paid local tester.</h2>
        <ol className="how-grid">
          {STEPS.map((s) => (
            <li key={s.title}>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <SiteFooter />
    </div>
  );
}
