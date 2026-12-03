import type { CorridorSymbol } from "@/lib/celo-config";

export const REPO_URL = "https://github.com/t1dem/corridorqa";

export interface Market {
  code: "BR" | "NG" | "ID" | "CO" | "AR";
  country: string;
  city: string;
  symbol: CorridorSymbol;
  /** Indicative local amount for $1.20, used only when a live Textile quote is unavailable (demo mode). */
  demoAmount: string;
  ripio: boolean;
}

export const MARKETS: Record<CorridorSymbol, Market> = {
  wBRL: { code: "BR", country: "Brazil", city: "São Paulo", symbol: "wBRL", demoAmount: "6.64", ripio: true },
  cNGN: { code: "NG", country: "Nigeria", city: "Lagos", symbol: "cNGN", demoAmount: "1,726.40", ripio: false },
  IDRX: { code: "ID", country: "Indonesia", city: "Jakarta", symbol: "IDRX", demoAmount: "22,140.00", ripio: false },
  wCOP: { code: "CO", country: "Colombia", city: "Bogotá", symbol: "wCOP", demoAmount: "4,169.30", ripio: true },
  wARS: { code: "AR", country: "Argentina", city: "Buenos Aires", symbol: "wARS", demoAmount: "2,086.10", ripio: true },
};

export const MARKET_LIST: Market[] = Object.values(MARKETS);

export function marketByCode(code?: string | null): Market | undefined {
  return MARKET_LIST.find((m) => m.code === code);
}
