import type { CorridorSymbol } from "@/lib/celo-config";

/*
 * Local money written the way a person in that country reads it: R$ 8,46 · ₦1,439 · Rp 18.450 · $ 4.960 COP.
 * Hand-rolled instead of Intl so the server and every phone print exactly the same string.
 */

interface LocalStyle {
  prefix: string;
  suffix: string;
  decimals: number;
  group: string;
  decimal: string;
}

const STYLE: Record<CorridorSymbol, LocalStyle> = {
  wBRL: { prefix: "R$ ", suffix: "", decimals: 2, group: ".", decimal: "," },
  cNGN: { prefix: "₦", suffix: "", decimals: 0, group: ",", decimal: "." },
  IDRX: { prefix: "Rp ", suffix: "", decimals: 0, group: ".", decimal: "," },
  wCOP: { prefix: "$ ", suffix: " COP", decimals: 0, group: ".", decimal: "," },
  wARS: { prefix: "$ ", suffix: " ARS", decimals: 0, group: ".", decimal: "," },
};

function group(digits: string, separator: string) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

export function formatLocal(corridor: CorridorSymbol, amount: number) {
  const style = STYLE[corridor];
  const [whole, fraction] = Math.abs(amount).toFixed(style.decimals).split(".");
  const body = group(whole, style.group) + (fraction ? style.decimal + fraction : "");
  return `${amount < 0 ? "−" : ""}${style.prefix}${body}${style.suffix}`;
}

export function formatUsd(amount: number) {
  return `$${amount.toFixed(2)}`;
}

/** Local units per 1 USD₮, short: 5.53 or 1,439. */
export function formatRate(rate: number) {
  return rate >= 100 ? group(Math.round(rate).toString(), ",") : rate.toFixed(2);
}
