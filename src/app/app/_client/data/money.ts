import type { CorridorSymbol } from "@/lib/celo-config";
import { rewardToUnits, USDT_UNITS_PER_DOLLAR } from "@/lib/ledger-money";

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

export function formatUsdUnits(units: bigint | number) {
  const micro = BigInt(units);
  const negative = micro < 0n;
  const absolute = negative ? -micro : micro;
  const perDollar = BigInt(USDT_UNITS_PER_DOLLAR);
  const whole = absolute / perDollar;
  const fraction = (absolute % perDollar).toString().padStart(6, "0");
  const decimals = fraction.replace(/0+$/, "").padEnd(2, "0");
  return `$${negative ? "-" : ""}${whole}.${decimals}`;
}

export function formatUsd(amount: number) {
  return formatUsdUnits(rewardToUnits(amount));
}
