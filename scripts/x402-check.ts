import fs from "node:fs";
import path from "node:path";
import {
  checkX402Approvals,
  checkX402SpendCap,
  deserializeSession,
  keyHashForSessionOrKey,
  signX402Payment,
  signerFromPrivateKey,
  type SerializedSession,
} from "@altananetwork/sdk";
import { createPublicClient, formatUnits, http, isAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import { readSettlementSessionBudget } from "../src/lib/altana-policy";
import { CELO_CHAIN_ID, CELO_CONTRACTS, CELO_RPC_OPTIONS, CELO_RPC_URL, USDT_DECIMALS, isTransactionHash } from "../src/lib/celo-config";
import { readWeeklyX402Spend, recordMainnetX402Call, reserveWalletSpend } from "../src/lib/mainnet-ledger";
import { USEBUY_ENDPOINTS, probeUsebuyX402Quote } from "../src/lib/x402-client";

const endpoint = USEBUY_ENDPOINTS.CHAINSTACK_CELO;
const maxPaymentRaw = 10_000n;
const payee: Address = "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B";
const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] });

const paymentChallenge = z.object({
  x402Version: z.literal(2),
  resource: z.object({
    url: z.literal(endpoint),
    description: z.string().max(512).optional(),
    mimeType: z.literal("application/json").optional(),
  }),
  accepts: z.array(z.unknown()).max(40),
});
const usdtRequirement = z.object({
  scheme: z.literal("exact"),
  network: z.literal(`eip155:${CELO_CHAIN_ID}`),
  asset: z.string().transform((value) => value.toLowerCase()).pipe(z.literal(CELO_CONTRACTS.USDT.toLowerCase())),
  payTo: z.string().transform((value) => value.toLowerCase()).pipe(z.literal(payee.toLowerCase())),
  amount: z.string().refine((value) => /^\\d{1,5}$/.test(value) && BigInt(value) > 0n && BigInt(value) <= maxPaymentRaw),
  maxTimeoutSeconds: z.number().int().min(1).max(60),
  extra: z.object({
    name: z.literal("Tether USD"),
    version: z.literal("1"),
    assetTransferMethod: z.literal("eip3009").optional(),
  }),
});

const paymentReceipt = z.object({
  success: z.literal(true),
  network: z.literal(`eip155:${CELO_CHAIN_ID}`),
  transaction: z.custom<Hex>((value) => typeof value === "string" && isTransactionHash(value)),
  payer: z.string().optional(),
});

async function main() {
  const execute = process.argv.includes("--execute");
  if (execute && process.argv.includes("--quote")) throw new Error("Choose one of --execute or --quote.");
  if (!execute) {
    const quote = await probeUsebuyX402Quote();
    console.log(JSON.stringify(quote, null, 2));
    return;
  }

  const sessionPath = path.resolve(process.cwd(), "data/session.local.json");
  const sessionPk = process.env.ALTANA_SESSION_PRIVATE_KEY as Hex | undefined;
  if (!fs.existsSync(sessionPath) || !sessionPk) throw new Error("Missing saved Altana session or session key.");
  const saved = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as { status?: string; session: SerializedSession };
  if (saved.status && saved.status !== "granted") throw new Error("The saved Altana session grant is incomplete.");
  const session = deserializeSession(saved.session, signerFromPrivateKey(sessionPk));
  const wallet = process.env.ALTANA_WALLET_ADDRESS?.trim();
  if (!wallet || !isAddress(wallet) || session.walletAddress.toLowerCase() !== wallet.toLowerCase() ||
      !Number.isSafeInteger(session.expiry) || session.expiry * 1_000 <= Date.now()) {
    throw new Error("The saved Altana session is expired or belongs to another wallet.");
  }

  const init = { method: "POST", redirect: "error", body } as const;
  const headers = new Headers({ "Content-Type": "application/json" });
  const response = await fetch(endpoint, { ...init, headers, signal: AbortSignal.timeout(12_000) });
  const challenge = response.headers.get("payment-required");
  await response.body?.cancel();
  if (response.status !== 402 || !challenge || challenge.length > 16_384) {
    throw new Error("usebuy.ai did not return a supported payment challenge.");
  }
  const decoded = paymentChallenge.parse(JSON.parse(Buffer.from(challenge, "base64").toString("utf8")));
  const offers = decoded.accepts.flatMap((offer) => {
    const option = usdtRequirement.safeParse(offer);
    return option.success ? [option.data] : [];
  });
  if (offers.length !== 1) throw new Error("usebuy.ai did not quote one approved Celo USD₮ payment at or below $0.01.");
  const offer = offers[0];
  const requirement = {
    ...offer, asset: CELO_CONTRACTS.USDT, payTo: payee, resource: decoded.resource, x402Version: decoded.x402Version,
  };
  const publicClient = createPublicClient({ transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });
  const [approvals, sdkSpendCap] = await Promise.all([
    checkX402Approvals(session, requirement, { publicClient }),
    checkX402SpendCap(session, requirement, { publicClient }),
  ]);
  const amountRaw = BigInt(offer.amount);
  if (!approvals.ok || !sdkSpendCap.ok) {
    throw new Error("The Altana session does not have the required payment approvals or USD₮ budget.");
  }
  if (session.expiry * 1_000 <= Date.now() + offer.maxTimeoutSeconds * 1_000) {
    throw new Error("The session expires before the payment authorization window ends.");
  }

  const pendingPath = reserveWalletSpend(wallet, "x402", endpoint);
  let paymentHeader: string;
  try {
    const budget = await readSettlementSessionBudget(wallet, keyHashForSessionOrKey(session));
    const spentX402 = readWeeklyX402Spend(wallet);
    if (budget.spentThisWeekUsdtRaw + spentX402 + amountRaw > budget.weeklyCapUsdtRaw) {
      throw new Error("The payment would exceed the weekly USD₮ cap.");
    }
    paymentHeader = (await signX402Payment(session, requirement)).header;
  } catch (error) {
    fs.unlinkSync(pendingPath);
    throw error;
  }

  headers.set("X-PAYMENT", paymentHeader);
  headers.set("PAYMENT-SIGNATURE", paymentHeader);
  const paid = await fetch(endpoint, { ...init, headers, signal: AbortSignal.timeout(12_000) });
  const receipt = paid.headers.get("payment-response") || paid.headers.get("x-payment-response");
  await paid.body?.cancel();
  console.log(`usebuy.ai Celo RPC payment returned HTTP ${paid.status}.`);
  if (!paid.ok || !receipt || receipt.length > 16_384) {
    throw new Error(`usebuy.ai did not confirm payment. Check ${pendingPath} before retrying.`);
  }

  const confirmation = paymentReceipt.parse(JSON.parse(Buffer.from(receipt, "base64").toString("utf8")));
  if (confirmation.payer && confirmation.payer.toLowerCase() !== wallet.toLowerCase()) {
    throw new Error("The payment receipt names a different wallet.");
  }
  fs.writeFileSync(pendingPath, JSON.stringify({ endpoint, txHash: confirmation.transaction }), { mode: 0o600 });
  recordMainnetX402Call({
    id: `x402-${Date.now()}`,
    endpoint,
    capability: "chainstack.celo.rpc",
    amountUsdt: formatUnits(amountRaw, USDT_DECIMALS),
    walletAddress: wallet,
    txOrReceipt: confirmation.transaction,
    executedAt: new Date().toISOString(),
  });
  fs.unlinkSync(pendingPath);
  console.log("Recorded paid usebuy.ai x402 call in data/mainnet-ledger.json.");
}

main().catch((error: unknown) => {
  console.error("x402-check failed:", error instanceof Error ? error.message.split("\n", 1)[0] : "Unknown error");
  process.exitCode = 1;
});
