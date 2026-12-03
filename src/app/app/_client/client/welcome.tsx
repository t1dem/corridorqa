"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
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

/** Plays only while on screen, so a looping video never runs in the background. The landing page shows it too. */
export function SampleVideo({ className }: { className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) void video.play().catch(() => {});
      else video.pause();
    });
    observer.observe(video);
    return () => observer.disconnect();
  }, []);
  return (
    <video ref={ref} className={className ?? css.video} src="/preview/feira-boa-pix.mp4" poster="/preview/feira-boa-pix-poster.jpg"
      muted loop playsInline preload="none" />
  );
}
