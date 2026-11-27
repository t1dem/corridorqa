"use client";

import { useEffect, useRef } from "react";

/**
 * Dotted horizon behind the demo window: a dim character field that brightens along one curved rim,
 * warm in the middle and cool at the edges. Drawn once per resize, no animation loop.
 */
const CHARS = " .·-:+=*#";

function hash(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function Horizon() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;

    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const W = canvas.clientWidth;
      const H = canvas.clientHeight;
      if (!W || !H) return;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      const cw = 6;
      const ch = 7;
      ctx.font = `600 ${ch + 1}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textBaseline = "top";

      const peak = W * 0.58;
      const span = Math.max(W, 900);
      for (let y = 0; y < H; y += ch) {
        for (let x = 0; x < W; x += cw) {
          const dx = (x - peak) / span;
          const rim = H * 0.3 + H * 1.6 * dx * dx;
          const d = y - rim;
          let a: number;
          if (d < 0) {
            a = 0.45 * Math.exp(d / 34); // thin haze above the rim
          } else {
            a = Math.exp(-d / (H * 0.32)) * (0.62 + 0.38 * Math.sin(x * 0.013 + y * 0.05 + Math.sin(x * 0.004) * 3));
          }
          const edge = 1 - Math.min(1, Math.abs(x - W / 2) / (W * 0.48));
          a *= Math.pow(edge, 0.75) * Math.min(1, (H - y) / (H * 0.3));
          a *= 0.65 + 0.7 * hash(x, y);
          if (a < 0.06) continue;

          const idx = Math.min(CHARS.length - 1, Math.floor(a * CHARS.length * 1.15));
          const warm = Math.exp(-((x - peak) ** 2) / (2 * (W * 0.16) ** 2)) * (d > 0 ? 1 : 0.35);
          const r = Math.round(150 + (232 - 150) * warm);
          const g = Math.round(156 + (184 - 156) * warm);
          const b = Math.round(168 + (128 - 168) * warm);
          ctx.fillStyle = `rgba(${r},${g},${b},${Math.min(0.92, a * 1.15)})`;
          ctx.fillText(CHARS[idx], x, y);
        }
      }
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  return <canvas ref={ref} className="horizon" aria-hidden />;
}
