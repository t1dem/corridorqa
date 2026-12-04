import Link from "next/link";
import { SiteFooter, SiteNav } from "@/components/SiteNav";
import css from "./_landing/landing.module.css";

export default function Home() {
  return (
    <div className={`page ${css.landing}`}>
      <SiteNav />

      <main>
        <section className={css.hero}>
          <div className={css.heroText}>
            <h1 className={css.h1}>Your checkout, on real phones in São Paulo, Lagos and Jakarta.</h1>
            <p className={css.lead}>
              Local testers run your checkout on their own phone and record the screen. An agent checks each recording
              and pays them $1 to $2 in local money.
            </p>
            <div className={css.ctas}>
              <Link href="/app" className="btn btn-action btn-lg">Open app</Link>
              <Link href="/app?demo" className={`btn btn-lg ${css.ghost}`}>Open demo</Link>
            </div>
          </div>

          {/* Earth at night from NASA's city-lights map (public domain): Brazil on the left, Africa on the right. */}
          <picture className={css.planet}>
            <source media="(max-width: 767px)" srcSet="/landing/earth-phone.webp" width={390} height={330} />
            <img src="/landing/earth.webp" alt="" width={1440} height={450} decoding="async" fetchPriority="high" />
          </picture>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
