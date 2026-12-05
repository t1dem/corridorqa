"use node";

import { CELO, isAltanaError, keyHashForSessionOrKey, type SerializedSession } from "@altananetwork/sdk";
import { verifyTx } from "@celo/attribution-tags";
import { v } from "convex/values";
import { setTimeout } from "node:timers/promises";
import { createClient, createPublicClient, erc20Abi, formatUnits, http, isAddress, rpcSchema, zeroAddress, type Hex } from "viem";
import { celo } from "viem/chains";
import {
  buildAtomicSettlementCalls, checkPayoutOnChain, createCorridorAltanaClient, evaluatePolicyPreFlight,
  previewPayoutMinimumFailure, readSettlementSessionBudget, signedSettlementDeadlineMs,
} from "../src/lib/altana-policy";
import {
  celoscanTxUrl, CELO_CONTRACTS, CELO_RPC_OPTIONS, CELO_RPC_URL, getActiveAttributionTag, isTransactionHash,
  MAX_PER_MISSION_USDT_RAW, MAX_RELAY_FEE_USDT_RAW,
} from "../src/lib/celo-config";
import { restoreSettlementSession, verifySettlementReceipt } from "../src/lib/settlement";
import { checkRecipientHygiene } from "../src/lib/sybil-check";
import {
  assertTextileQuoteFresh, requestFirmQuote, submitFirmQuoteTx, TextileQuoteTooLowError, usdtToRaw,
} from "../src/lib/textile-fx";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import { scheduleOperatorAlert } from "./lib/telegram";
import { EXPIRED_QUOTE, MAX_SETTLEMENT_QUEUE_STEPS, reconcileRetryDelay, SETTLEMENT_QUEUE_DELAY_MS } from "./payouts";

type RelayStatus = {
  status: number | string;
  receipts?: { chainId?: number | string; transactionHash?: string }[];
};

const relay = createClient({
  transport: http(CELO.relayUrl, CELO_RPC_OPTIONS),
  rpcSchema: rpcSchema<[{ Method: "wallet_getCallsStatus"; Parameters: [string]; ReturnType: RelayStatus }]>(),
});

function relayTransactionHash(result: RelayStatus): Hex | undefined {
  const { receipts } = result;
  if (!Array.isArray(receipts)) return undefined;
  const onCelo = receipts.filter((receipt) => Number(receipt.chainId) === CELO.chainId);
  const reportedHash = (onCelo.length === 1 ? onCelo[0] :
    onCelo.length === 0 && receipts.length === 1 && receipts[0].chainId === undefined ? receipts[0] : undefined)
    ?.transactionHash;
  const hash = typeof reportedHash === "string" ? reportedHash.toLowerCase() : undefined;
  return hash && isTransactionHash(hash) ? hash : undefined;
}

async function waitForRelay(callsId: string, recordHash: (txHash: Hex) => Promise<void>) {
  const deadline = Date.now() + 120_000;
  let recordedHash: Hex | undefined;
  while (Date.now() < deadline) {
    const result = await relay.request({ method: "wallet_getCallsStatus", params: [callsId] }).catch(() => null);
    if (result) {
      const code = Number(result.status);
      const confirmed = result.status === "CONFIRMED" || (code >= 200 && code < 300);
      const failed = result.status === "FAILED" || (code >= 300 && code < 700);
      const hash = relayTransactionHash(result);
      if (hash && hash !== recordedHash) {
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

// Altana's execute re-quotes the relay fee, so the pre-send cap can't bind what is charged. The session's weekly
// cap is the hard bound; anything above the per-payout cap is for the operator to look at.
function alertRelayFee(ctx: ActionCtx, txHash: string, relayFeeUsdt: string) {
  return scheduleOperatorAlert(ctx, `Payout ${celoscanTxUrl(txHash)} paid a relay fee of ${relayFeeUsdt} USDT, ` +
    `above the ${formatUnits(MAX_RELAY_FEE_USDT_RAW, 6)} USDT cap.`);
}

export const settle = internalAction({
  args: { payoutId: v.id("payouts"), attempt: v.number() },
  handler: async (ctx, args): Promise<void> => {
    if (!await ctx.runMutation(internal.payouts.startAttempt, args)) {
      const waiting = await ctx.runQuery(internal.payouts.getForSettlement, args);
      if (!waiting || waiting.attemptStartedAt !== undefined || waiting.sendStartedAt !== undefined ||
          waiting.callsId || waiting.txHash) return;
      const queueSteps = waiting.settlementQueueSteps ?? 0;
      if (queueSteps >= MAX_SETTLEMENT_QUEUE_STEPS) {
        await ctx.runMutation(internal.payouts.finishFailed, {
          ...args, reason: "Another payout is still settling. You can retry this payout.",
        });
        return;
      }
      await ctx.scheduler.runAfter(SETTLEMENT_QUEUE_DELAY_MS, internal.payoutSettlement.settle, args);
      return;
    }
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
      const previewFailure = previewPayoutMinimumFailure({
        corridor, previewLocalAmount: payout.localAmount, buyAmountRaw: quote.buyAmountRaw, attempt: payout.attempt,
      });
      if (previewFailure) throw new SettlementFailure(previewFailure);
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

      failureReason = "Could not prepare the payout for submission.";
      // A finalized block taken before submission is a lower bound that survives a reorg.
      const { number: sendBlockNumber } = await publicClient.getBlock({ blockTag: "finalized" });
      if (sendBlockNumber === null) throw new Error("Celo did not return a finalized block number.");
      const textileOrderDeadlineMs = signedSettlementDeadlineMs(quote.transactions.swap.data);
      failureReason = EXPIRED_QUOTE;
      assertTextileQuoteFresh(quote);
      failureReason = "Could not prepare the payout for submission.";
      if (!await ctx.runMutation(internal.payouts.startSend, {
        ...args,
        firmBuyAmountRaw: quote.buyAmountRaw,
        firmTakerPaysRaw: quote.takerPaysRaw,
        textileOrderDeadlineMs,
        sendBlockNumber: Number(sendBlockNumber),
        sendTreasury: treasury,
      })) return;

      try {
        assertTextileQuoteFresh(quote);
      } catch {
        await ctx.runMutation(internal.payouts.finishQuoteExpiredBeforeBroadcast, args);
        return;
      }
      // From this point, a lost relay response could hide a submitted payment.
      // execute re-prepares the intent, so the quote-time cap is a sanity gate and the onchain weekly cap is the hard bound.
      const execution = await client.execute({ ...intent, noWait: true });
      callsId = execution.callsId;
      knownHash = execution.transactionHash;
      if (!await ctx.runMutation(internal.payouts.recordRelayResult, { ...args, callsId, txHash: knownHash })) {
        throw new Error("Altana returned conflicting payout identifiers.");
      }

      const { confirmed, txHash } = execution.status === "CONFIRMED"
        ? { confirmed: true, txHash: knownHash }
        : await waitForRelay(callsId, async (hash) => {
          knownHash = hash;
          if (!await ctx.runMutation(internal.payouts.recordRelayResult, { ...args, callsId: execution.callsId, txHash: hash })) {
            throw new Error("Altana returned conflicting payout identifiers.");
          }
        });
      if (!confirmed || !txHash) throw new Error("Altana did not confirm the payout.");

      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 15_000, checkReplacement: false });
      if (receipt.transactionHash.toLowerCase() !== txHash.toLowerCase()) {
        throw new Error("Celo returned a receipt for a different transaction.");
      }
      const { humanLocal, spentUsdt, relayFeeUsdt, relayFeeRaw, ripioUrl } = verifySettlementReceipt({ receipt, quote, corridor, recipient });
      if (relayFeeRaw > MAX_RELAY_FEE_USDT_RAW) await alertRelayFee(ctx, txHash, relayFeeUsdt);
      const tag = await verifyTx({ client: publicClient, hash: txHash }).catch(() => null);
      const paid = await ctx.runMutation(internal.payouts.finishPaid, {
        ...args, txHash, localAmount: Number(humanLocal), spentUsdt: Number(spentUsdt),
        relayFeeUsdt: Number(relayFeeUsdt),
        fxRate: Number(humanLocal) / Number(spentUsdt), ripioUrl: ripioUrl ?? undefined,
        attributionTagVerified: tag?.codes.includes(attributionTag) ?? false,
      });
      if (!paid) throw new Error("The Celo receipt could not be claimed for this attempt.");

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

export const reconcile = internalAction({
  args: { payoutId: v.id("payouts"), attempt: v.optional(v.number()), step: v.optional(v.number()) },
  handler: async (ctx, args): Promise<void> => {
    const payout = await ctx.runQuery(internal.payouts.getForReconciliation, { payoutId: args.payoutId, attempt: args.attempt });
    if (!payout) return;
    const attempt = { payoutId: args.payoutId, attempt: payout.attempt };
    const step = Math.max(0, Math.floor(args.step ?? 0));
    const reschedule = async () => {
      const delay = reconcileRetryDelay(step);
      if (delay !== undefined) {
        await ctx.scheduler.runAfter(delay, internal.payoutSettlement.reconcile, { ...attempt, step: step + 1 });
      }
    };

    const treasury = payout.sendTreasury;
    const recipient = payout.recipientWallet.toLowerCase();
    if (!isAddress(treasury) || !isAddress(recipient)) return;

    let recordedHash = payout.txHash;
    let knownHash = payout.txHash && isTransactionHash(payout.txHash) ? payout.txHash : undefined;
    if (!knownHash && payout.callsId) {
      const status = await relay.request({ method: "wallet_getCallsStatus", params: [payout.callsId] }).catch(() => null);
      const hash = status ? relayTransactionHash(status) : undefined;
      if (hash) {
        if (!await ctx.runMutation(internal.payouts.recordRelayResult, { ...attempt, callsId: payout.callsId, txHash: hash })) return;
        recordedHash = knownHash = hash;
      }
    }

    const publicClient = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });
    const result = await checkPayoutOnChain({
      chain: publicClient,
      corridor: payout.corridor,
      recipient,
      treasury,
      fromBlock: BigInt(payout.sendBlockNumber),
      buyAmountRaw: payout.firmBuyAmountRaw,
      takerPaysRaw: payout.firmTakerPaysRaw,
      orderDeadlineMs: payout.textileOrderDeadlineMs,
      knownTxHash: knownHash,
    });

    if (result.kind === "paid") {
      const { humanLocal, spentUsdt, relayFeeUsdt, relayFeeRaw, ripioUrl } = result.verification;
      if (relayFeeRaw > MAX_RELAY_FEE_USDT_RAW) await alertRelayFee(ctx, result.txHash, relayFeeUsdt);
      const attributionTag = getActiveAttributionTag();
      const tag = await verifyTx({ client: publicClient, hash: result.txHash }).catch(() => null);
      await ctx.runMutation(internal.payouts.finishPaid, {
        ...attempt,
        txHash: result.txHash,
        localAmount: Number(humanLocal),
        spentUsdt: Number(spentUsdt),
        relayFeeUsdt: Number(relayFeeUsdt),
        fxRate: Number(humanLocal) / Number(spentUsdt),
        ripioUrl: ripioUrl ?? undefined,
        attributionTagVerified: tag?.codes.includes(attributionTag) ?? false,
      });
      return;
    }
    if (result.kind === "unsent") {
      const marked = await ctx.runMutation(internal.payouts.markReconciledUnsent, {
        ...attempt, callsId: payout.callsId, txHash: recordedHash,
      });
      if (!marked) {
        // A concurrent check may have saved a relay hash and stopped before checking its receipt.
        await ctx.scheduler.runAfter(0, internal.payoutSettlement.reconcile, { ...attempt, step: 0 });
      }
      return;
    }
    if (result.kind === "pending") await reschedule();
  },
});
