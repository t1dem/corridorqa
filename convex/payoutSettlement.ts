"use node";

import { CELO, isAltanaError, keyHashForSessionOrKey, type SerializedSession } from "@altananetwork/sdk";
import { verifyTx } from "@celo/attribution-tags";
import { v } from "convex/values";
import { setTimeout } from "node:timers/promises";
import { createClient, createPublicClient, erc20Abi, http, isAddress, rpcSchema, zeroAddress, type Hex } from "viem";
import { celo } from "viem/chains";
import {
  buildAtomicSettlementCalls, createCorridorAltanaClient, evaluatePolicyPreFlight, readSettlementSessionBudget,
} from "../src/lib/altana-policy";
import {
  CELO_CONTRACTS, CELO_RPC_OPTIONS, CELO_RPC_URL, getActiveAttributionTag, isTransactionHash, MAX_PER_MISSION_USDT_RAW,
  MAX_RELAY_FEE_USDT_RAW,
} from "../src/lib/celo-config";
import { restoreSettlementSession, verifySettlementReceipt } from "../src/lib/settlement";
import { checkRecipientHygiene } from "../src/lib/sybil-check";
import {
  assertTextileQuoteFresh, meetsPreviewPayoutMinimum, requestFirmQuote, submitFirmQuoteTx, TextileQuoteTooLowError, usdtToRaw,
} from "../src/lib/textile-fx";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";

type RelayStatus = {
  status: number | string;
  receipts?: { chainId?: number | string; transactionHash?: string }[];
};

const relay = createClient({
  transport: http(CELO.relayUrl, CELO_RPC_OPTIONS),
  rpcSchema: rpcSchema<[{ Method: "wallet_getCallsStatus"; Parameters: [string]; ReturnType: RelayStatus }]>(),
});

async function waitForRelay(callsId: string, recordHash: (txHash: Hex) => Promise<void>) {
  const deadline = Date.now() + 120_000;
  let recordedHash: Hex | undefined;
  while (Date.now() < deadline) {
    const result = await relay.request({ method: "wallet_getCallsStatus", params: [callsId] }).catch(() => null);
    if (result) {
      const code = Number(result.status);
      const confirmed = result.status === "CONFIRMED" || (code >= 200 && code < 300);
      const failed = result.status === "FAILED" || (code >= 300 && code < 700);
      const receipts = result.receipts ?? [];
      const hash = (receipts.find((receipt) => Number(receipt.chainId) === CELO.chainId) ??
        receipts.find((receipt) => receipt.chainId === undefined))?.transactionHash;
      if (hash && isTransactionHash(hash) && hash !== recordedHash) {
        await recordHash(hash);
        recordedHash = hash;
      }
      if (confirmed || failed) return { confirmed, txHash: recordedHash };
    }
    await setTimeout(2_000);
  }
  return { confirmed: false };
}

class SettlementFailure extends Error {}

export const settle = internalAction({
  args: { payoutId: v.id("payouts"), attempt: v.number() },
  handler: async (ctx, args): Promise<void> => {
    if (!await ctx.runMutation(internal.payouts.startAttempt, args)) return;
    let failureReason = "The payout amount or wallet configuration is invalid.";
    let callsId: string | undefined;
    let knownHash: Hex | undefined;
    try {
      const payout = await ctx.runQuery(internal.payouts.getForSettlement, args);
      if (!payout) return;
      const { corridor, rewardUsdt, recipientWallet } = payout;
      const treasury = process.env.ALTANA_WALLET_ADDRESS?.trim().toLowerCase();
      if (!treasury || !isAddress(treasury) || treasury === zeroAddress) {
        throw new SettlementFailure("The treasury wallet is missing or invalid.");
      }
      const recipient = recipientWallet.toLowerCase();
      if (!isAddress(recipient)) throw new SettlementFailure("The recipient wallet address is invalid.");
      const hygiene = await checkRecipientHygiene({ recipient, treasuryAddress: treasury, skipRpc: true });
      if (!hygiene.valid) throw new SettlementFailure(hygiene.blockedReason);

      const amountUsdtRaw = BigInt(usdtToRaw(rewardUsdt));
      failureReason = "An Altana settlement session is missing, invalid or expired.";
      const privateKey = process.env.ALTANA_SESSION_PRIVATE_KEY?.trim();
      const sessionJson = process.env.ALTANA_SESSION_JSON?.trim();
      if (!privateKey || !/^0x[0-9a-fA-F]{64}$/.test(privateKey) || !sessionJson) {
        throw new SettlementFailure(failureReason);
      }
      const saved = JSON.parse(sessionJson) as { status: string; session: SerializedSession };
      if (saved.status !== "granted") throw new SettlementFailure(failureReason);
      const session = restoreSettlementSession(saved.session, privateKey as Hex, treasury);

      const apiKey = process.env.TEXTILE_API_KEY?.trim();
      if (!apiKey) throw new SettlementFailure("Textile firm quotes are not configured.");
      const publicClient = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });
      failureReason = "Could not verify the treasury’s USDT balance on Celo.";
      const balance = await publicClient.readContract({
        address: CELO_CONTRACTS.USDT, abi: erc20Abi, functionName: "balanceOf", args: [treasury],
      });
      if (balance < amountUsdtRaw) throw new SettlementFailure("The treasury has insufficient USDT for this payout.");

      failureReason = "The Altana session is unavailable, expired, or lacks the required on-chain permissions.";
      const keyHash = keyHashForSessionOrKey(session);
      const budget = await readSettlementSessionBudget(treasury, keyHash, { verifyCallScope: true });
      const policy = { ...budget, maxPerMissionUsdtRaw: MAX_PER_MISSION_USDT_RAW, treasuryAddress: treasury, revoked: false };
      const preflight = evaluatePolicyPreFlight({ amountUsdtRaw, recipient, corridor, policy });
      if (!preflight.allowed) throw new SettlementFailure(preflight.reason);

      failureReason = "Textile did not provide an executable firm quote for this payout.";
      const quote = await requestFirmQuote({ corridor, sellAmountUsdt: rewardUsdt, taker: treasury, apiKey }).catch((error: unknown) => {
        if (error instanceof TextileQuoteTooLowError) throw new SettlementFailure(error.message);
        throw error;
      });
      if (payout.localAmount !== undefined && !meetsPreviewPayoutMinimum(corridor, payout.localAmount, quote.buyAmountRaw)) {
        throw new SettlementFailure("Textile quoted a rate below the amount shown to the tester. You can retry this payout.");
      }
      const takerPaysRaw = BigInt(quote.takerPaysRaw);
      failureReason = "Could not prepare the atomic payout from the Textile quote.";
      const allowance = await publicClient.readContract({
        address: CELO_CONTRACTS.USDT, abi: erc20Abi, functionName: "allowance", args: [treasury, quote.reactor],
      });
      const calls = buildAtomicSettlementCalls({
        reactor: quote.reactor, currentUsdtAllowance: allowance, takerPaysRaw, swapCall: quote.transactions.swap,
        corridor, recipient, buyAmountRaw: BigInt(quote.buyAmountRaw),
      });

      failureReason = "Altana could not quote a fee for this payout.";
      const attributionTag = getActiveAttributionTag();
      const client = createCorridorAltanaClient(attributionTag);
      const intent = { session, calls, chainId: CELO.chainId, feeToken: [CELO_CONTRACTS.USDT] };
      const fee = await client.quoteExecute(intent);
      if (fee.fundedFromChainId !== undefined || fee.feeToken.toLowerCase() !== CELO_CONTRACTS.USDT.toLowerCase()) {
        throw new SettlementFailure("Altana did not quote a USDT fee on Celo.");
      }
      if (fee.fee > MAX_RELAY_FEE_USDT_RAW) {
        throw new SettlementFailure("Altana quoted a relay fee above the safety cap. You can retry this payout.");
      }
      if (fee.feeTokenDeficit > 0n || balance < takerPaysRaw + fee.fee) {
        throw new SettlementFailure("The treasury has insufficient USDT for the payout and relay fee.");
      }

      failureReason = "Could not recheck the Altana session and its spending limit.";
      const currentBudget = await readSettlementSessionBudget(treasury, keyHash, { verifyCallScope: true });
      const currentCheck = evaluatePolicyPreFlight({
        amountUsdtRaw: takerPaysRaw, recipient, corridor, policy: { ...policy, ...currentBudget },
      });
      if (!currentCheck.allowed) throw new SettlementFailure(currentCheck.reason);

      failureReason = "The Textile firm quote expired before submission.";
      assertTextileQuoteFresh(quote);
      if (!await ctx.runMutation(internal.payouts.startSend, args)) return;

      // From this point, a lost relay response could hide a submitted payment.
      // execute re-prepares the intent, so the quote-time cap is a sanity gate and the onchain weekly cap is the hard bound.
      const execution = await client.execute({ ...intent, noWait: true });
      callsId = execution.callsId;
      knownHash = execution.transactionHash;
      await ctx.runMutation(internal.payouts.recordRelayResult, { ...args, callsId, txHash: knownHash });

      const { confirmed, txHash } = execution.status === "CONFIRMED"
        ? { confirmed: true, txHash: knownHash }
        : await waitForRelay(callsId, async (hash) => {
          knownHash = hash;
          await ctx.runMutation(internal.payouts.recordRelayResult, { ...args, callsId: execution.callsId, txHash: hash });
        });
      if (!confirmed || !txHash) throw new Error("Altana did not confirm the payout.");

      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 15_000, checkReplacement: false });
      const { humanLocal, spentUsdt, relayFeeUsdt, relayFeeRaw, ripioUrl } = verifySettlementReceipt({ receipt, quote, corridor, recipient });
      if (relayFeeRaw > MAX_RELAY_FEE_USDT_RAW) {
        console.error("Confirmed payout exceeded the relay fee safety cap", txHash, relayFeeUsdt);
      }
      const tag = await verifyTx({ client: publicClient, hash: txHash }).catch(() => null);
      await ctx.runMutation(internal.payouts.finishPaid, {
        ...args, txHash, localAmount: Number(humanLocal), spentUsdt: Number(spentUsdt),
        relayFeeUsdt: Number(relayFeeUsdt),
        fxRate: Number(humanLocal) / Number(spentUsdt), ripioUrl: ripioUrl ?? undefined,
        attributionTagVerified: tag?.codes.includes(attributionTag) ?? false,
      });

      const textile = await submitFirmQuoteTx({ rfqId: quote.rfqId, txHash, claimToken: quote.claimToken, apiKey }).catch(() => null);
      if (!textile?.ok) console.warn("Textile confirmation failed for paid transaction", txHash);
    } catch (error) {
      if (error instanceof SettlementFailure) failureReason = error.message;
      if (isAltanaError(error) && error.code === "insufficient_funds") {
        failureReason = "The treasury has insufficient funds for the Altana payout.";
      }
      await ctx.runMutation(internal.payouts.finishFailed, { ...args, reason: failureReason, callsId, txHash: knownHash });
    }
  },
});
