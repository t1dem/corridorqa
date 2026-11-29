"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { MARKETS } from "@/components/model";
import { cx, s } from "../ui/ui";
import css from "./welcome.module.css";

const SAMPLE = MARKETS.wBRL;

/** First screen for a client with no tasks: what the service does in three lines, next to a tester's recording. */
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
        <Link href="/app/new" className={cx(s.btn, s.btnPrimary, css.cta)}>Create your first task</Link>
      </div>
      <div className={css.art} aria-hidden>
        <Phone><SampleVideo /></Phone>
      </div>
    </div>
  );
}

/** The tester's iPhone during a screen recording: Apple's iPhone 17 Pro bezel (Silver) drawn over the screen. */
function Phone({ children }: { children: ReactNode }) {
  return (
    <div className={css.device}>
      <div className={css.screen}>
        <StatusBar />
        {children}
      </div>
      <img className={css.bezel} src="/preview/iphone-17-pro-silver.png" alt="" />
    </div>
  );
}

/** iOS status bar. During a screen recording iOS puts the clock in a red capsule. */
function StatusBar() {
  return (
    <div className={css.statusBar}>
      <span className={css.clock}>9:41</span>
      <span className={css.indicators}>
        <svg viewBox="0 0 18 12" aria-hidden><rect x="0" y="8" width="3" height="4" rx="1" /><rect x="5" y="5.5" width="3" height="6.5" rx="1" /><rect x="10" y="3" width="3" height="9" rx="1" /><rect x="15" y="0" width="3" height="12" rx="1" /></svg>
        <b>4G</b>
        <svg viewBox="0 0 27 13" aria-hidden><rect x="0.5" y="0.5" width="23" height="12" rx="3.5" fill="none" stroke="currentColor" opacity="0.4" /><rect x="2" y="2" width="17" height="9" rx="2" /><rect x="25" y="4.5" width="1.6" height="4" rx="0.8" opacity="0.4" /></svg>
      </span>
    </div>
  );
}

/** Plays only while on screen, so a looping video never runs in the background. */
function SampleVideo() {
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
    <video ref={ref} src="/preview/feira-boa-pix.mp4" poster="/preview/feira-boa-pix.jpg"
      muted loop playsInline preload="auto" />
  );
}
