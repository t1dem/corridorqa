"use node";

import { createPublicClient, erc20Abi, formatUnits, http, parseAbiItem, parseUnits } from "viem";
import { celo } from "viem/chains";
import {
  CELO_CHAIN_ID, CELO_CONTRACTS, CELO_RPC_OPTIONS, CELO_RPC_URL, celoscanTxUrl, MAX_PER_MISSION_USDT_RAW, USDT_DECIMALS,
} from "../src/lib/celo-config";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { payoutWalletAddress } from "./lib/deposits";
import { scheduleOperatorAlert } from "./lib/telegram";

const APPROVAL = parseAbiItem("event Approval(address indexed owner, address indexed spender, uint256 value)");
const BLOCKS_PER_SCAN = 5_000n;
const DEFAULT_LOW_FLOAT_USDT = "5";
const client = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });

/**
 * Two things the operator must hear about on the payout wallet:
 * - its USDT float is running low, so payouts will start failing;
 * - a USDT approval it did not make itself. Settlement only ever approves the Textile reactor for one payout,
 *   so any other approval means the session key is being misused: revoke it (`pnpm session:revoke -- --execute`).
 */
export const check = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const wallet = payoutWalletAddress();
    if (!wallet) return;
    const [chainId, head, balance] = await Promise.all([
      client.getChainId(),
      client.getBlockNumber({ cacheTime: 0 }),
      client.readContract({ address: CELO_CONTRACTS.USDT, abi: erc20Abi, functionName: "balanceOf", args: [wallet] }),
    ]);
    if (chainId !== CELO_CHAIN_ID) throw new Error("Payout watch RPC must point to Celo mainnet.");

    const fromBlock = await ctx.runMutation(internal.payoutWatchState.nextBlock, { wallet, head });
    if (fromBlock <= head) {
      const toBlock = fromBlock + BLOCKS_PER_SCAN - 1n < head ? fromBlock + BLOCKS_PER_SCAN - 1n : head;
      const logs = await client.getLogs({
        address: CELO_CONTRACTS.USDT, event: APPROVAL, args: { owner: wallet }, fromBlock, toBlock, strict: true,
      });
      const reactor = CELO_CONTRACTS.TEXTILE_REACTOR.toLowerCase();
      const strange = logs.filter(({ args }) =>
        args.value > 0n && (args.spender.toLowerCase() !== reactor || args.value > MAX_PER_MISSION_USDT_RAW));
      if (await ctx.runMutation(internal.payoutWatchState.advance, { wallet, fromBlock, toBlock })) {
        for (const { args, transactionHash } of strange) {
          await scheduleOperatorAlert(ctx, `Unexpected USDT approval from the payout wallet: ${
            formatUnits(args.value, USDT_DECIMALS)} USDT to ${args.spender}. Revoke the session now. ${
            transactionHash ? celoscanTxUrl(transactionHash) : ""}`.trim());
        }
      }
    }

    const threshold = parseUnits(process.env.PAYOUT_FLOAT_ALERT_USDT?.trim() || DEFAULT_LOW_FLOAT_USDT, USDT_DECIMALS);
    if (await ctx.runMutation(internal.payoutWatchState.lowFloat, { wallet, low: balance < threshold })) {
      await scheduleOperatorAlert(ctx, `Payout wallet float is ${formatUnits(balance, USDT_DECIMALS)} USDT. ` +
        `Top it up from the deposit wallet: send USDT to ${wallet}.`);
    }
  },
});
