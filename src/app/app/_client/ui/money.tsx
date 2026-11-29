import type { CorridorSymbol } from "@/lib/celo-config";
import { formatLocal, formatUsd } from "../data/money";
import { cx } from "./ui";
import css from "./money.module.css";

/**
 * An amount the way the reader thinks about it. Testers read local money first (R$ 8,30, then "$1.50 · wBRL");
 * clients read USD first. Green only when the money was actually paid or earned.
 */
export function Money({ usd, corridor, local, lead = "local", size = "medium", earned, className }: {
  usd: number;
  corridor: CorridorSymbol;
  /** Local amount if known exactly (a settled payout); otherwise usd × rate is passed in by the caller. */
  local: number;
  lead?: "local" | "usd";
  size?: "small" | "medium" | "large" | "hero";
  earned?: boolean;
  className?: string;
}) {
  const localText = formatLocal(corridor, local);
  const main = lead === "local" ? localText : formatUsd(usd);
  const sub = lead === "local" ? `${formatUsd(usd)} · ${corridor}` : `${localText} · ${corridor}`;
  return (
    <span className={cx(css.money, css[size], className)}>
      <span className={cx(css.main, earned && css.earned)}>{main}</span>
      <span className={css.sub}>{sub}</span>
    </span>
  );
}
