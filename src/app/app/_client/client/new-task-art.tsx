"use client";

import { useEffect, useRef, type PointerEvent } from "react";
import type { CorridorSymbol } from "@/lib/celo-config";
import { CORRIDORS, marketFor } from "../data/format";
import { GLOBE_COUNTRIES, GLOBE_COUNTRY, GLOBE_LAND } from "./globe-dots";
import css from "./new-task.module.css";

/* The globe in the task preview. Canvas, redrawn only while it moves, on resize or when the theme changes. */

const RAD = Math.PI / 180;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Sizes the canvas for the screen and hands back the theme colors, read fresh on every draw. */
function setup(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!ctx || !width || !height) return null; // hidden on narrow screens
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  return {
    ctx, width, height, dpr,
    colors() {
      const style = getComputedStyle(canvas);
      return {
        ink: style.getPropertyValue("--ink").trim() || "#888",
        bg: style.getPropertyValue("--bg").trim() || "#fff",
        line: style.getPropertyValue("--line-strong").trim() || "#888",
      };
    },
  };
}

function watchTheme(draw: () => void) {
  const observer = new MutationObserver(draw);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-app-theme"] });
  return () => observer.disconnect();
}

/* ── A dotted globe that turns to the picked country, lights it up and pings its city. ── */

const POINTS = (() => {
  const points: { lat: number; lon: number; country: number }[] = [];
  for (let i = 0; i < GLOBE_LAND.length; i += 2) {
    points.push({ lat: (GLOBE_LAND[i] / 10) * RAD, lon: (GLOBE_LAND[i + 1] / 10) * RAD, country: Number(GLOBE_COUNTRY[i / 2]) });
  }
  return points;
})();

type View = { lon: number; lat: number };

export function GlobeArt({ corridor }: { corridor: CorridorSymbol }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const view = useRef<View | null>(null);
  const lit = useRef<{ country: number; amount: number }[]>([]);
  const drawRef = useRef<() => void>(() => {});
  const turnRef = useRef<(to: View, ms: number) => void>(() => {});
  const drag = useRef<{ x: number; y: number; from: View } | null>(null);
  const market = marketFor(corridor);
  const target = { lon: market.lon, lat: Math.max(-20, Math.min(20, market.lat)) + 8 };

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let surface = setup(canvas);
    const country = GLOBE_COUNTRIES.indexOf(market.code) + 1;
    const reduce = prefersReducedMotion();
    let frame = 0;
    let pingT = 1;

    function draw() {
      if (!view.current || !surface) return;
      const { ctx, width: size, dpr } = surface;
      const { ink, bg } = surface.colors();
      const r = size / 2 - 22;
      const c = size / 2 - 6;
      const lon0 = view.current.lon * RAD;
      const lat0 = view.current.lat * RAD;
      const sinLat0 = Math.sin(lat0);
      const cosLat0 = Math.cos(lat0);
      const project = (lat: number, lon: number) => {
        const cosLat = Math.cos(lat);
        const dl = lon - lon0;
        return {
          x: c + r * cosLat * Math.sin(dl),
          y: c - r * (cosLat0 * Math.sin(lat) - sinLat0 * cosLat * Math.cos(dl)),
          z: sinLat0 * Math.sin(lat) + cosLat0 * cosLat * Math.cos(dl),
        };
      };
      const glow = new Map(lit.current.map((entry) => [entry.country, entry.amount]));

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      // Matte ceramic ball lit from the top left, with a soft contact shadow, to sit with the still renders.
      const dark = document.documentElement.dataset.appTheme === "dark";
      const shadow = ctx.createRadialGradient(c, c + r + 2, 0, c, c + r + 2, r * 0.9);
      shadow.addColorStop(0, dark ? "rgba(0,0,0,0.9)" : "rgba(20,20,30,0.16)");
      shadow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.globalAlpha = 1;
      ctx.fillStyle = shadow;
      ctx.beginPath(); ctx.ellipse(c, c + r + 2, r * 0.8, r * 0.1, 0, 0, Math.PI * 2); ctx.fill();
      const ball = ctx.createRadialGradient(c - r * 0.4, c - r * 0.45, r * 0.05, c, c, r * 1.05);
      ball.addColorStop(0, dark ? "#34343b" : "#ffffff");
      ball.addColorStop(0.55, dark ? "#1e1e23" : "#f1f1f3");
      ball.addColorStop(1, dark ? "#0f0f12" : "#d9d9de");
      ctx.fillStyle = ball;
      ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2); ctx.fill();

      ctx.fillStyle = ink;
      for (const point of POINTS) {
        const p = project(point.lat, point.lon);
        if (p.z < 0) continue; // the ball is opaque, the far side stays hidden
        const g = glow.get(point.country) ?? 0;
        const base = 0.1 + 0.36 * p.z;
        ctx.globalAlpha = base + (1 - base) * g;
        ctx.beginPath(); ctx.arc(p.x, p.y, (0.75 + 0.7 * p.z) * (1 + 0.45 * g), 0, Math.PI * 2); ctx.fill();
      }

      for (const symbol of CORRIDORS) {
        if (symbol === corridor) continue;
        const city = marketFor(symbol);
        const p = project(city.lat * RAD, city.lon * RAD);
        if (p.z < 0.1) continue;
        ctx.globalAlpha = 0.5 * p.z;
        ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2); ctx.fill();
      }

      const city = project(market.lat * RAD, market.lon * RAD);
      if (city.z > 0) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1.5;
        ctx.fillStyle = bg;
        ctx.beginPath(); ctx.arc(city.x, city.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = ink;
        ctx.beginPath(); ctx.arc(city.x, city.y, 2, 0, Math.PI * 2); ctx.fill();
        if (pingT < 1) {
          ctx.globalAlpha = 0.55 * (1 - pingT);
          ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(city.x, city.y, 5 + 28 * easeOut(pingT), 0, Math.PI * 2); ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    }

    /** Turns the globe to a view, lights the picked country while it turns, then pings its city once. */
    function turn(to: View, ms: number) {
      cancelAnimationFrame(frame);
      const from = view.current ?? to;
      const dLon = ((to.lon - from.lon + 540) % 360) - 180;
      const fromLit = lit.current.filter((entry) => entry.country !== country);
      const startLit = lit.current.find((entry) => entry.country === country)?.amount ?? 0;
      const duration = reduce || !view.current ? 0 : ms;
      const ping = reduce ? 0 : 1300;
      const start = performance.now();
      function tick(now: number) {
        const elapsed = now - start;
        const t = duration ? Math.min(1, elapsed / duration) : 1;
        const eased = easeOut(t);
        view.current = { lon: from.lon + dLon * eased, lat: from.lat + (to.lat - from.lat) * eased };
        const glowIn = duration ? Math.min(1, Math.max(0, (elapsed - duration * 0.5) / (duration * 0.6))) : 1;
        lit.current = [
          ...fromLit.map((entry) => ({ country: entry.country, amount: entry.amount * (1 - eased) })).filter((entry) => entry.amount > 0.01),
          { country, amount: startLit + (1 - startLit) * easeOut(glowIn) },
        ];
        pingT = ping && startLit < 1 ? Math.min(1, Math.max(0, (elapsed - duration * 0.85) / ping)) : 1;
        draw();
        if (t < 1 || pingT < 1 || glowIn < 1) frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
    }

    drawRef.current = draw;
    turnRef.current = turn;
    turn(target, 1100);
    const unwatch = watchTheme(draw);
    // The column changes width with the window, so the bitmap is resized to stay sharp.
    const resize = new ResizeObserver(() => { surface = setup(canvas); draw(); });
    resize.observe(canvas);
    return () => { cancelAnimationFrame(frame); unwatch(); resize.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [corridor]);

  // Drag to spin the globe by hand; on release it eases back to the picked country.
  function down(event: PointerEvent<HTMLCanvasElement>) {
    if (!view.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, from: view.current };
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    const start = drag.current;
    if (!start) return;
    view.current = {
      lon: start.from.lon - (event.clientX - start.x) * 0.5,
      lat: Math.max(-60, Math.min(60, start.from.lat + (event.clientY - start.y) * 0.4)),
    };
    drawRef.current();
  }
  function up() {
    if (!drag.current) return;
    drag.current = null;
    turnRef.current(target, 1400);
  }

  return (
    <canvas ref={ref} className={css.globe} onPointerDown={down} onPointerMove={move} onPointerUp={up}
      onPointerCancel={up} aria-label={`Globe showing ${market.city}, ${market.country}`} role="img" />
  );
}
