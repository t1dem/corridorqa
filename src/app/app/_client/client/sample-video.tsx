"use client";

import { useEffect, useRef } from "react";
import css from "./welcome.module.css";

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
