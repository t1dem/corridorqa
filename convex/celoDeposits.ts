"use node";

import { ConvexError, v } from "convex/values";
import {
  createPublicClient, formatUnits, http, isHash, parseAbiItem, parseEventLogs, parseUnits, recoverMessageAddress, type Address,
} from "viem";
import { celo } from "viem/chains";
import { CELO_CHAIN_ID, CELO_CONTRACTS, CELO_RPC_OPTIONS, CELO_RPC_URL, USDT_DECIMALS } from "../src/lib/celo-config";
import { internal } from "./_generated/api";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import {
  DEPOSIT_CONFIRMATIONS, MIN_DEPOSIT_AMOUNT_UNITS, payoutWalletAddress, requireTreasury, type ScannedDepositTransfer,
} from "./lib/deposits";

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const BLOCKS_PER_SCAN = 1_000n;
const TRANSFERS_PER_MUTATION = 50;
const client = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });

async function getCeloHead() {
  const [chainId, head] = await Promise.all([client.getChainId(), client.getBlockNumber({ cacheTime: 0 })]);
  if (chainId !== CELO_CHAIN_ID) throw new Error("Deposit RPC must point to Celo mainnet.");
  return head;
}

/**
 * Celo is an OP-stack L2: blocks near the head are "unsafe" until their data is posted to Ethereum, and the
 * sequencer can still replace them. Money moves on the books only from "safe" blocks, about two minutes behind.
 */
async function getSafeBlockNumber() {
  const { number } = await client.getBlock({ blockTag: "safe" });
  if (number === null) throw new Error("Celo did not return a safe block.");
  return number;
}

async function getConfirmedThrough() {
  const [head, safe] = await Promise.all([getCeloHead(), getSafeBlockNumber()]);
  const deep = head - DEPOSIT_CONFIRMATIONS;
  return { head, confirmedThrough: safe < deep ? safe : deep };
}

function depositLogKey(transfer: ScannedDepositTransfer) {
  return JSON.stringify([
    transfer.txHash.toLowerCase(), transfer.logIndex, transfer.blockNumber.toString(),
    transfer.sender.toLowerCase(), transfer.amountUnits.toString(),
  ]);
}

function sameDepositLogs(left: ScannedDepositTransfer[], right: ScannedDepositTransfer[]) {
  const first = left.map(depositLogKey).sort();
  const second = right.map(depositLogKey).sort();
  return first.length === second.length && first.every((key, index) => key === second[index]);
}

async function fetchDepositLogs(
  rpcClient: typeof client, treasury: Address, fromBlock: bigint, toBlock: bigint,
): Promise<ScannedDepositTransfer[]> {
  const logs = await rpcClient.getLogs({
    address: CELO_CONTRACTS.USDT, event: TRANSFER, args: { to: treasury }, fromBlock, toBlock, strict: true,
  });
  return logs.map(({ transactionHash, logIndex, blockNumber, args, removed }) => {
    if (removed || transactionHash === null || logIndex === null || blockNumber === null ||
      blockNumber < fromBlock || blockNumber > toBlock || args.to.toLowerCase() !== treasury) {
      throw new Error("Celo RPC returned an invalid deposit log.");
    }
    return { txHash: transactionHash, logIndex, blockNumber, sender: args.from, amountUnits: args.value };
  });
}

async function fetchVerifiedDepositLogs(treasury: Address, fromBlock: bigint, toBlock: bigint) {
  const verifyUrl = process.env.CELO_RPC_VERIFY_URL?.trim();
  if (!verifyUrl) return fetchDepositLogs(client, treasury, fromBlock, toBlock);
  const verifyClient = createPublicClient({ chain: celo, transport: http(verifyUrl, CELO_RPC_OPTIONS) });
  const [primary, verifyChainId, verification] = await Promise.all([
    fetchDepositLogs(client, treasury, fromBlock, toBlock),
    verifyClient.getChainId(),
    fetchDepositLogs(verifyClient, treasury, fromBlock, toBlock),
  ]);
  if (verifyChainId !== CELO_CHAIN_ID) throw new Error("Deposit verification RPC must point to Celo mainnet.");
  if (!sameDepositLogs(primary, verification)) throw new Error("Celo deposit RPCs returned inconsistent logs.");
  return primary;
}

export const verifyWalletLink = action({
  args: { nonce: v.string(), signature: v.string() },
  handler: async (ctx, { nonce, signature }): Promise<{ address: string }> => {
    if (!/^0x[a-fA-F0-9]{130}$/.test(signature)) {
      throw new ConvexError("Enter a valid wallet signature.");
    }
    const { address, message } = await ctx.runQuery(internal.walletLinks.getChallenge, { nonce });
    const signer = await recoverMessageAddress({ message, signature: signature as `0x${string}` }).catch(() => null);
    if (signer?.toLowerCase() !== address) throw new ConvexError("The signature does not match the wallet address.");
    const linkedAfterBlock = await getCeloHead();
    return ctx.runMutation(internal.walletLinks.finishLink, { nonce, linkedAfterBlock });
  },
});

type ScanResult = { scannedThroughBlock: number | null; caughtUp?: boolean; blocksBehind?: number };

function scanResult(scannedThrough: bigint | null, confirmedThrough: bigint): ScanResult {
  const behind = scannedThrough === null ? confirmedThrough + 1n : confirmedThrough - scannedThrough;
  const blocksBehind = behind > 0n ? Number(behind) : 0;
  return {
    scannedThroughBlock: scannedThrough === null ? null : Number(scannedThrough),
    caughtUp: blocksBehind === 0,
    blocksBehind,
  };
}

async function scan(ctx: ActionCtx): Promise<ScanResult> {
  const treasury = requireTreasury();
  const { head, confirmedThrough } = await getConfirmedThrough();
  const fromBlock = await ctx.runMutation(internal.clientLedger.getNextBlock, { treasury, head });
  if (fromBlock > confirmedThrough) return scanResult(fromBlock > 0n ? fromBlock - 1n : null, confirmedThrough);

  const maxBlock = fromBlock + BLOCKS_PER_SCAN - 1n;
  const toBlock = maxBlock < confirmedThrough ? maxBlock : confirmedThrough;
  const logs = await fetchVerifiedDepositLogs(treasury, fromBlock, toBlock);
  const transfers = logs.filter((transfer) => transfer.amountUnits >= MIN_DEPOSIT_AMOUNT_UNITS);
  // The cursor advances only after every batch commits. A retry can replay committed batches safely.
  const batchCount = Math.max(1, Math.ceil(transfers.length / TRANSFERS_PER_MUTATION));
  let scanned = fromBlock - 1n;
  for (let batchIndex = 0; batchIndex < batchCount; batchIndex++) {
    const start = batchIndex * TRANSFERS_PER_MUTATION;
    scanned = await ctx.runMutation(internal.clientLedger.recordDepositBatch, {
      treasury,
      fromBlock,
      advanceToBlock: batchIndex === batchCount - 1 ? toBlock : undefined,
      transfers: transfers.slice(start, start + TRANSFERS_PER_MUTATION),
    });
  }
  return scanResult(scanned, confirmedThrough);
}

export const scanCron = internalAction({
  args: {},
  handler: scan,
});

export const checkMyDeposit = action({
  args: {},
  handler: async (ctx): Promise<ScanResult> => {
    await ctx.runMutation(internal.clientLedger.allowDepositCheck, {});
    try {
      return await scan(ctx);
    } catch (error) {
      console.error("Celo deposit scan failed", error);
      throw new ConvexError("Could not check for deposits. Try again in a minute.");
    }
  },
});

/**
 * The operator records a withdrawal they sent by hand from the deposit wallet:
 * `npx convex run celoDeposits:confirmWithdrawal '{"withdrawalId":"…","txHash":"0x…"}'`.
 * It is marked paid only if that transaction moved exactly the requested USDT from the deposit wallet to the client.
 */
export const confirmWithdrawal = internalAction({
  args: { withdrawalId: v.id("withdrawals"), txHash: v.string() },
  handler: async (ctx, { withdrawalId, txHash: input }): Promise<void> => {
    const txHash = input.trim().toLowerCase();
    if (!isHash(txHash)) throw new ConvexError("Enter a Celo transaction hash.");
    const withdrawal = await ctx.runQuery(internal.clientLedger.getWithdrawal, { withdrawalId });
    if (!withdrawal || withdrawal.status !== "requested") throw new ConvexError("This withdrawal is not waiting to be sent.");
    const treasury = requireTreasury();
    const [receipt, { confirmedThrough }] = await Promise.all([
      client.getTransactionReceipt({ hash: txHash }), getConfirmedThrough(),
    ]);
    if (receipt.status !== "success") throw new ConvexError("That transaction failed on Celo.");
    if (receipt.blockNumber > confirmedThrough) {
      throw new ConvexError("Celo hasn't posted that block to Ethereum yet. Run this again in a few minutes.");
    }
    const transfers = parseEventLogs({ abi: [TRANSFER], logs: receipt.logs, eventName: "Transfer" })
      .filter((log) => log.address.toLowerCase() === CELO_CONTRACTS.USDT.toLowerCase());
    const match = transfers.some(({ args }) => args.from.toLowerCase() === treasury &&
      args.to.toLowerCase() === withdrawal.toAddress && args.value === withdrawal.amountUnits);
    if (!match) {
      throw new ConvexError("That transaction does not send the requested USDT from the deposit wallet to the client.");
    }
    await ctx.runMutation(internal.clientLedger.markWithdrawalPaid, { withdrawalId, txHash });
  },
});

/**
 * For a client who can't link a browser wallet, e.g. one paying from an exchange: they send USDT straight to the
 * payout wallet, and the operator credits it to their balance:
 * `npx convex run celoDeposits:creditOperatorFunding '{"ownerId":"…","txHash":"0x…","amountUsdt":"4"}'`.
 * The transaction must have moved at least that much USDT into the payout wallet, and it can be credited once.
 * Credit less than was sent when part of it pays for the session grant.
 */
export const creditOperatorFunding = internalAction({
  args: { ownerId: v.id("users"), txHash: v.string(), amountUsdt: v.string() },
  handler: async (ctx, { ownerId, txHash: input, amountUsdt }): Promise<void> => {
    const txHash = input.trim().toLowerCase();
    if (!isHash(txHash)) throw new ConvexError("Enter a Celo transaction hash.");
    if (!/^\d+(\.\d{1,6})?$/.test(amountUsdt.trim())) throw new ConvexError("Enter the amount in USDT, like 4 or 4.50.");
    const amountUnits = parseUnits(amountUsdt.trim(), USDT_DECIMALS);
    if (amountUnits <= 0n) throw new ConvexError("The amount must be above zero.");
    const wallet = payoutWalletAddress();
    if (!wallet) throw new ConvexError("The payout wallet is missing or invalid.");
    const [receipt, { confirmedThrough }] = await Promise.all([
      client.getTransactionReceipt({ hash: txHash }), getConfirmedThrough(),
    ]);
    if (receipt.status !== "success") throw new ConvexError("That transaction failed on Celo.");
    if (receipt.blockNumber > confirmedThrough) {
      throw new ConvexError("Celo hasn't posted that block to Ethereum yet. Run this again in a few minutes.");
    }
    const received = parseEventLogs({ abi: [TRANSFER], logs: receipt.logs, eventName: "Transfer" })
      .filter((log) => log.address.toLowerCase() === CELO_CONTRACTS.USDT.toLowerCase() && log.args.to.toLowerCase() === wallet)
      .reduce((sum, log) => sum + log.args.value, 0n);
    if (received < amountUnits) {
      throw new ConvexError(`That transaction moved ${formatUnits(received, USDT_DECIMALS)} USDT into the payout wallet.`);
    }
    await ctx.runMutation(internal.clientLedger.recordOperatorFunding, { ownerId, txHash, amountUnits });
  },
});
