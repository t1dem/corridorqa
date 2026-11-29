import type { CorridorSymbol } from "@/lib/celo-config";

export type { CorridorSymbol };

export const REPO_URL = "https://github.com/t1dem/corridorqa";

export interface Market {
  code: "BR" | "NG" | "ID" | "CO" | "AR";
  country: string;
  city: string;
  symbol: CorridorSymbol;
  /** Indicative local amount for $1.20, used only when a live Textile quote is unavailable (demo mode). */
  demoAmount: string;
  ripio: boolean;
  /** City coordinates, used to place the market on the landing FX strip. */
  lat: number;
  lon: number;
}

export const MARKETS: Record<CorridorSymbol, Market> = {
  wBRL: { code: "BR", country: "Brazil", city: "São Paulo", symbol: "wBRL", demoAmount: "6.64", ripio: true, lat: -23.55, lon: -46.63 },
  cNGN: { code: "NG", country: "Nigeria", city: "Lagos", symbol: "cNGN", demoAmount: "1,726.40", ripio: false, lat: 6.52, lon: 3.38 },
  IDRX: { code: "ID", country: "Indonesia", city: "Jakarta", symbol: "IDRX", demoAmount: "22,140.00", ripio: false, lat: -6.21, lon: 106.85 },
  wCOP: { code: "CO", country: "Colombia", city: "Bogotá", symbol: "wCOP", demoAmount: "4,169.30", ripio: true, lat: 4.71, lon: -74.07 },
  wARS: { code: "AR", country: "Argentina", city: "Buenos Aires", symbol: "wARS", demoAmount: "2,086.10", ripio: true, lat: -34.6, lon: -58.38 },
};

export const MARKET_LIST: Market[] = Object.values(MARKETS);
/** The four corridors shown by default (Argentina stays opt-in for testers). */
export const ACTIVE_MARKETS: Market[] = [MARKETS.wBRL, MARKETS.cNGN, MARKETS.IDRX, MARKETS.wCOP];

export function marketByCode(code?: string | null): Market | undefined {
  return MARKET_LIST.find((m) => m.code === code);
}

export function formatLocal(value?: string | null): string {
  if (!value) return "—";
  const n = Number(value.replace(/,/g, ""));
  if (!Number.isFinite(n)) return value;
  const digits = n >= 1000 ? 0 : 2;
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Indicative rate for 1 USD₮, from a $1.20 quote amount. */
export function rateFromAmount(amount: string, usdt = "1.20"): string {
  const n = Number(amount.replace(/,/g, "")) / Number(usdt);
  if (!Number.isFinite(n) || n <= 0) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : 2, minimumFractionDigits: n >= 100 ? 0 : 2 });
}

export function hostPath(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
    return `${u.hostname.replace(/^www\./, "")}${path}`;
  } catch {
    return url;
  }
}

export function shortAddr(value: string, head = 6, tail = 4): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}
