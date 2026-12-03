import { deserializeSession, signerFromPrivateKey, type SerializedSession } from "@altananetwork/sdk";
import { erc20Abi, formatUnits, isAddress, parseEventLogs, type Address, type Hex, type TransactionReceipt } from "viem";
import { buildRipioOffRampUrl, CELO_CONTRACTS, CORRIDOR_TOKENS, USDT_DECIMALS, type CorridorSymbol } from "./celo-config";
import type { TextileFirmQuote } from "./textile-fx";

export function restoreSettlementSession(saved: SerializedSession, privateKey: Hex, walletAddress: Address) {
  const session = deserializeSession(saved, signerFromPrivateKey(privateKey));
  if (!isAddress(session.walletAddress) || session.walletAddress.toLowerCase() !== walletAddress.toLowerCase() ||
      !Number.isSafeInteger(session.expiry) || session.expiry * 1_000 <= Date.now()) {
    throw new Error("The saved Altana session is expired or belongs to another wallet.");
  }
  return session;
}

export function verifySettlementReceipt(params: {
  receipt: TransactionReceipt;
  quote: Pick<TextileFirmQuote, "buyAmountRaw" | "takerPaysRaw" | "taker">;
  corridor: CorridorSymbol;
  recipient: Address;
}) {
  const { receipt, quote, corridor, recipient } = params;
  const token = CORRIDOR_TOKENS[corridor];
  const buyAmountRaw = BigInt(quote.buyAmountRaw);
  const paid = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs }).some((log) =>
    log.address.toLowerCase() === token.address.toLowerCase() &&
    log.args.from.toLowerCase() === quote.taker.toLowerCase() &&
    log.args.to.toLowerCase() === recipient.toLowerCase() &&
    log.args.value === buyAmountRaw,
  );
  if (receipt.status !== "success" || !paid) {
    throw new Error(`Celo receipt ${receipt.transactionHash} does not confirm the expected payout. Check it before retrying.`);
  }

  const takerPaysRaw = BigInt(quote.takerPaysRaw);
  const usdtOutRaw = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs }).reduce(
    (sum, log) => log.address.toLowerCase() === CELO_CONTRACTS.USDT.toLowerCase() &&
      log.args.from.toLowerCase() === quote.taker.toLowerCase() ? sum + log.args.value : sum,
    0n,
  );
  const relayFeeRaw = usdtOutRaw - takerPaysRaw;
  const humanLocal = formatUnits(buyAmountRaw, token.decimals);
  const spentUsdt = formatUnits(takerPaysRaw, USDT_DECIMALS);
  const relayFeeUsdt = formatUnits(relayFeeRaw, USDT_DECIMALS);
  const ripioUrl = buildRipioOffRampUrl({ corridor, humanAmount: humanLocal, recipientAddress: recipient });
  return { humanLocal, spentUsdt, relayFeeUsdt, relayFeeRaw, ripioUrl };
}
