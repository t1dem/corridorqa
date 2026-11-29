export const USDT_UNITS_PER_DOLLAR = 1_000_000;
export const INSUFFICIENT_BALANCE = "Add funds to cover this task's reward.";

export function rewardToUnits(usdt: number) {
  return Math.round(usdt * USDT_UNITS_PER_DOLLAR);
}

export function unitsToUsdt(units: bigint | number) {
  return Number(units) / USDT_UNITS_PER_DOLLAR;
}

export function walletLinkMessage(ownerId: string, address: string, nonce: string, expiresAt: number) {
  return [
    "Link this wallet to your CorridorQA account for USD₮ deposits on Celo.",
    "This signature does not authorize a transaction.",
    "",
    `Account: ${ownerId}`,
    `Wallet: ${address}`,
    `Nonce: ${nonce}`,
    `Expires: ${new Date(expiresAt).toISOString()}`,
  ].join("\n");
}
