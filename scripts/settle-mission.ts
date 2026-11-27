import fs from "node:fs";
import path from "node:path";
import {
  CELO,
  deserializeSession,
  signerFromPrivateKey,
  type SerializedSession,
} from "@altananetwork/sdk";
import { verifyTx } from "@celo/attribution-tags";
import {
  createPublicClient,
  erc20Abi,
  http,
  isAddress,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { celo } from "viem/chains";
import {
  buildAtomicSettlementCalls,
  createCorridorAltanaClient,
  evaluatePolicyPreFlight,
} from "../src/lib/altana-policy";
import {
  ACTIVE_CORRIDORS,
  CELO_CONTRACTS,
  CELO_RPC_URL,
  USDT_DECIMALS,
  buildRipioOffRampUrl,
  celoscanTxUrl,
  getActiveAttributionTag,
  type CorridorSymbol,
} from "../src/lib/celo-config";
import {
  formatCorridorAmount,
  previewCorridorSwap,
  requestFirmQuote,
  submitFirmQuoteTx,
} from "../src/lib/textile-fx";
import { recordMainnetSettlement } from "../src/lib/mainnet-ledger";
import { checkRecipientHygiene } from "../src/lib/sybil-check";

/**
 * Atomic 1-tx Settlement via Altana Session Key + Textile FX RFQ v2 on Celo Mainnet.
 *
 * Usage:
 *   tsx --env-file=.env.local scripts/settle-mission.ts --corridor wBRL --amount 1.20 --recipient 0x... --dry-run
 *   tsx --env-file=.env.local scripts/settle-mission.ts --corridor wBRL --amount 1.20 --recipient 0x... --execute
 */
async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag: string, fallback?: string) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
  };

  const corridor = (getArg("--corridor", "wBRL") as CorridorSymbol) ?? "wBRL";
  const amountUsdt = getArg("--amount", "1.20")!;
  const recipient = getArg("--recipient") as Address | undefined;
  const execute = args.includes("--execute");

  if (!ACTIVE_CORRIDORS.includes(corridor)) {
    throw new Error(`Unsupported corridor: ${corridor}. Choose one of ${ACTIVE_CORRIDORS.join(", ")}`);
  }
  if (!recipient || !isAddress(recipient)) {
    throw new Error("Pass a valid --recipient 0x... independent tester wallet address.");
  }

  const walletAddress = process.env.ALTANA_WALLET_ADDRESS as Address | undefined;
  if (!walletAddress || !isAddress(walletAddress)) {
    throw new Error("ALTANA_WALLET_ADDRESS not found in .env.local. Run `pnpm wallet:init` first.");
  }

  const hygiene = await checkRecipientHygiene({
    recipient,
    treasuryAddress: walletAddress,
    skipRpc: !execute,
  });
  if (!hygiene.valid) {
    throw new Error(`Recipient hygiene REJECTED: ${hygiene.blockedReason}`);
  }
  for (const w of hygiene.warnings) {
    console.warn(`  [WARN] ${w}`);
  }

  // 1. Pre-flight Altana spend cap & allowlist check
  const policyCheck = evaluatePolicyPreFlight({
    amountUsdtRaw: parseUnits(amountUsdt, USDT_DECIMALS),
    recipient,
    corridor,
    policy: {
      maxPerMissionUsdtRaw: parseUnits("2.00", USDT_DECIMALS),
      weeklyCapUsdtRaw: parseUnits("10.00", USDT_DECIMALS),
      spentThisWeekUsdtRaw: 0n,
      allowedCorridors: ACTIVE_CORRIDORS,
      treasuryAddress: walletAddress,
      revoked: false,
    },
  });

  if (!policyCheck.allowed) {
    throw new Error(`Policy pre-flight REJECTED (${policyCheck.code}): ${policyCheck.reason}`);
  }

  console.log(`\nCorridorQA — Atomic 1-Tx Settlement (${execute ? "LIVE MAINNET" : "DRY-RUN $0"})`);
  console.log(`  Treasury:        ${walletAddress}`);
  console.log(`  Recipient:       ${recipient}`);
  console.log(`  Corridor:        $${amountUsdt} USD₮ -> ${corridor}`);
  console.log(`  Attribution Tag: ${getActiveAttributionTag()}`);

  if (!execute) {
    const preview = await previewCorridorSwap({ corridor, sellAmountUsdt: amountUsdt });
    console.log("\nLive Textile FX Preview ($0 spent):");
    console.log(JSON.stringify(preview, null, 2));
    if (preview.buyAmountHuman) {
      const ripio = buildRipioOffRampUrl({
        corridor,
        humanAmount: preview.buyAmountHuman,
        recipientAddress: recipient,
      });
      if (ripio) console.log(`  Ripio Off-Ramp: ${ripio}`);
    }
    console.log("\nDry-run complete ($0 spent). Pass `--execute` when session is granted and wallet is funded.");
    return;
  }

  // 2. Load granted Altana session
  const sessionPath = path.resolve(process.cwd(), "data/session.local.json");
  if (!fs.existsSync(sessionPath)) {
    throw new Error("No granted session found at data/session.local.json. Run `pnpm session:grant --execute` first.");
  }
  const saved = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as { session: SerializedSession };
  const sessionPk = process.env.ALTANA_SESSION_PRIVATE_KEY as Hex | undefined;
  if (!sessionPk) throw new Error("Missing ALTANA_SESSION_PRIVATE_KEY in .env.local.");

  const session = deserializeSession(saved.session, signerFromPrivateKey(sessionPk));
  const client = createCorridorAltanaClient();
  const publicClient = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL) });

  // 3. Request firm Textile FX quote (with 75s timeout; no inner suffix since Altana appends outer ERC-8021 tag)
  console.log("\nRequesting firm Textile FX RFQ quote...");
  const quote = await requestFirmQuote({
    corridor,
    sellAmountUsdt: amountUsdt,
    taker: walletAddress,
  });

  if (Date.now() > new Date(quote.expiresAt).getTime() - 5_000) {
    throw new Error("Firm quote expired too quickly; aborting broadcast.");
  }

  const currentAllowance = await publicClient.readContract({
    address: CELO_CONTRACTS.USDT,
    abi: erc20Abi,
    functionName: "allowance",
    args: [walletAddress, quote.reactor],
  });

  // 4. Build atomic 1-tx batch: [optional approve(0), approve(takerPays), Textile swap, localToken.transfer(recipient)]
  const calls = buildAtomicSettlementCalls({
    reactor: quote.reactor,
    currentUsdtAllowance: currentAllowance,
    takerPaysRaw: BigInt(quote.takerPaysRaw),
    swapCall: quote.transactions.swap,
    corridor,
    recipient,
    buyAmountRaw: BigInt(quote.buyAmountRaw),
  });

  console.log(`Executing atomic ${calls.length}-call Altana intent on Celo Mainnet...`);
  const execResult = await client.execute({
    session,
    calls,
    chainId: CELO.chainId,
    feeToken: [CELO_CONTRACTS.USDT],
  });

  const txHash = execResult.transactionHash;
  if (!txHash) {
    throw new Error(`Altana execute returned without transactionHash: ${JSON.stringify(execResult)}`);
  }
  console.log(`\nConfirmed Mainnet Tx: ${txHash}`);
  console.log(`  CeloScan:     ${celoscanTxUrl(txHash)}`);
  const humanLocal = formatCorridorAmount(corridor, quote.buyAmountRaw);
  console.log(`  Paid Amount:  ${humanLocal} ${corridor}`);

  // 5. Notify Textile FX & run ERC-8021 verifyTx
  const submitRes = await submitFirmQuoteTx({
    rfqId: quote.rfqId,
    txHash,
    claimToken: quote.claimToken,
  });
  console.log(`  Textile /submit: HTTP ${submitRes.status} (${submitRes.ok ? "OK" : "CHECK"})`);

  const tagVerification = await verifyTx({ client: publicClient, hash: txHash });
  console.log("  ERC-8021 verifyTx:", JSON.stringify(tagVerification));

  const ripio = buildRipioOffRampUrl({ corridor, humanAmount: humanLocal, recipientAddress: recipient });
  if (ripio) console.log(`  Ripio Off-Ramp: ${ripio}`);

  const tagJson = JSON.stringify(tagVerification);
  const expectedTag = getActiveAttributionTag();
  recordMainnetSettlement({
    id: `stl-${Date.now()}`,
    missionId: getArg("--mission", "msn-manual")!,
    missionTitle: getArg("--title", `Geo-QA ${corridor} payout`)!,
    testerHandle: getArg("--tester", "@independent_tester")!,
    recipientAddress: recipient,
    corridor,
    usdtSpent: amountUsdt,
    localAmountPaid: `${humanLocal} ${corridor}`,
    txHash,
    rfqId: quote.rfqId,
    attributionTagVerified: tagJson.includes(expectedTag),
    attributionCodes: tagJson.includes(expectedTag) ? ["altana", "corridorqa", expectedTag] : [],
    ripioUrl: ripio,
    settledAt: new Date().toISOString(),
  });
  console.log("  Recorded verified proof in data/mainnet-ledger.json.");
}

main().catch((err) => {
  console.error("settle-mission failed:", err);
  process.exit(1);
});
