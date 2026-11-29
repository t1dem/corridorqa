import { CORRIDOR_TOKENS } from "../src/lib/celo-config";
import { scanAllCorridors, usdtToRaw } from "../src/lib/textile-fx";

async function main() {
  const amount = process.argv[2] || "1.20";
  usdtToRaw(amount);
  console.log(`\nCorridorQA — Live Textile FX Liquidity Radar on Celo Mainnet ($${amount} USD₮)\n`);

  const quotes = await scanAllCorridors(amount);
  for (const q of quotes) {
    const meta = CORRIDOR_TOKENS[q.corridor];
    if (q.status === "preview") {
      console.log(
        `  [LIVE] ${q.corridor.padEnd(5)} (${meta.countryCode} ${meta.countryName.padEnd(9)}) | $${q.sellAmountUsdt} USD₮ -> ${q.buyAmountHuman} ${q.corridor} | rate=${q.effectiveRate} | makers=${q.openMarketQuotesReceived ?? "?"}`,
      );
    } else {
      console.log(
        `  [DOWN] ${q.corridor.padEnd(5)} (${meta.countryCode} ${meta.countryName.padEnd(9)}) | reason=${q.reason}`,
      );
    }
  }
  console.log("");
}

main().catch((err) => {
  console.error("fx-preview failed:", err);
  process.exit(1);
});
