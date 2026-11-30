"use node";

import { ConvexError, v } from "convex/values";
import { createPublicClient, http, parseAbiItem, recoverMessageAddress, type Address } from "viem";
import { celo } from "viem/chains";
import { CELO_CHAIN_ID, CELO_CONTRACTS, CELO_RPC_OPTIONS, CELO_RPC_URL } from "../src/lib/celo-config";
import { internal } from "./_generated/api";
import { action, internalAction, internalMutation, type ActionCtx } from "./_generated/server";
import {
  DEPOSIT_CONFIRMATIONS, MIN_DEPOSIT_AMOUNT_UNITS, findDepositCursor, recordDepositTransfers, requireTreasury,
  type ScannedDepositTransfer,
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

export const recordDepositBatch = internalMutation({
  args: {
    treasury: v.string(),
    fromBlock: v.int64(),
    advanceToBlock: v.optional(v.int64()),
    transfers: v.array(v.object({
      txHash: v.string(), logIndex: v.number(), blockNumber: v.int64(), sender: v.string(), amountUnits: v.int64(),
    })),
  },
  handler: async (ctx, { treasury, fromBlock, advanceToBlock, transfers }) => {
    if (treasury !== requireTreasury()) throw new Error("The treasury changed during the deposit scan.");
    const cursor = await findDepositCursor(ctx, treasury);
    if (!cursor) throw new Error("The deposit cursor is missing.");
    if (advanceToBlock !== undefined && advanceToBlock < fromBlock) throw new Error("Invalid deposit scan range.");
    // Confirmed logs remain valid after losing the cursor race; only cursor advancement is exclusive.
    await recordDepositTransfers(ctx, treasury, transfers);
    if (advanceToBlock === undefined || cursor.nextBlock !== fromBlock) return cursor.nextBlock - 1n;
    await ctx.db.patch("depositCursors", cursor._id, { nextBlock: advanceToBlock + 1n });
    return advanceToBlock;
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
  const head = await getCeloHead();
  const fromBlock = await ctx.runMutation(internal.clientLedger.getNextBlock, { treasury, head });
  const confirmedThrough = head - DEPOSIT_CONFIRMATIONS;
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
    scanned = await ctx.runMutation(internal.celoDeposits.recordDepositBatch, {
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
