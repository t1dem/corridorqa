"use client";

import Link from "next/link";
import { SampleVideo } from "./sample-video";
import { MARKETS } from "@/components/model";
import { buttonClass } from "../ui/ui";
import css from "./welcome.module.css";

const SAMPLE = MARKETS.wBRL;

/** First screen for a client with no checks: what the service does in three lines, next to a real recording. */
export function Welcome() {
  return (
    <div className={css.welcome}>
      <div className={css.intro}>
        <h1 className={css.title}>Watch a real person in {SAMPLE.city} use your site</h1>
        <ol className={css.steps}>
          <li>Paste a link and what to check</li>
          <li>A tester in {SAMPLE.city} records it on their phone</li>
          <li>The agent checks the video, you pay only if it passes</li>
        </ol>
        <Link href="/app/new" className={buttonClass("primary", "large", css.cta)}>Create your first check</Link>
      </div>
      <figure className={css.art}>
        <SampleVideo />
        <figcaption className={css.caption}>A tester’s recording of a sample shop, Vivo network, São Paulo</figcaption>
      </figure>
    </div>
  );
}
