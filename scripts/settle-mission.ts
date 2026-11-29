import fs from "node:fs";
import path from "node:path";
import {
  CELO,
  deserializeSession,
  keyHashForSessionOrKey,
  signerFromPrivateKey,
  type SerializedSession,
} from "@altananetwork/sdk";
import { verifyTx } from "@celo/attribution-tags";
import {
  createPublicClient,
  erc20Abi,
  formatUnits,
  http,
  isAddress,
  parseEventLogs,
  type Hex,
} from "viem";
import { celo } from "viem/chains";
import {
  buildAtomicSettlementCalls,
  createCorridorAltanaClient,
  evaluatePolicyPreFlight,
  readSettlementSessionBudget,
} from "../src/lib/altana-policy";
import {
  ACTIVE_CORRIDORS,
  CELO_CONTRACTS,
  CELO_RPC_URL,
  CELO_RPC_OPTIONS,
  CORRIDOR_TOKENS,
  DEFAULT_WEEKLY_CAP_USDT_RAW,
  MAX_PER_MISSION_USDT_RAW,
  USDT_DECIMALS,
  buildRipioOffRampUrl,
  celoscanTxUrl,
  getActiveAttributionTag,
  isCorridorSymbol,
} from "../src/lib/celo-config";
import {
  assertTextileQuoteFresh,
  previewCorridorSwap,
  requestFirmQuote,
  submitFirmQuoteTx,
  usdtToRaw,
} from "../src/lib/textile-fx";
import { readMainnetLedger, readWeeklyX402Spend, recordMainnetSettlement, reserveWalletSpend } from "../src/lib/mainnet-ledger";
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
  const getArg = (flag: string) => {
    const idx = args.indexOf(flag);
    if (idx === -1) return undefined;
    const value = args[idx + 1];
    if (!value || value.startsWith("--") || idx !== args.lastIndexOf(flag)) {
      throw new Error(`Provide exactly one value for ${flag}.`);
    }
    return value;
  };

  const corridor = getArg("--corridor") ?? "wBRL";
  const amountUsdt = getArg("--amount") ?? "1.20";
  const amountUsdtRaw = BigInt(usdtToRaw(amountUsdt));
  const missionId = getArg("--mission") ?? "msn-manual";
  const missionTitle = getArg("--title") ?? `Geo-QA ${corridor} payout`;
  const testerHandle = getArg("--tester") ?? "@independent_tester";
  const recipient = getArg("--recipient");
  const execute = args.includes("--execute");
  if (execute && args.includes("--dry-run")) throw new Error("Choose one of --execute or --dry-run.");
  if (execute && missionId !== "msn-manual" && readMainnetLedger({ failOnInvalid: true }).settlements.some((proof) => proof.missionId === missionId)) {
    throw new Error("A confirmed settlement already exists for this mission.");
  }

  if (!isCorridorSymbol(corridor)) {
    throw new Error(`Unsupported corridor: ${corridor}. Choose one of ${ACTIVE_CORRIDORS.join(", ")}`);
  }
  if (!recipient || !isAddress(recipient)) {
    throw new Error("Pass a valid --recipient 0x... independent tester wallet address.");
  }

  const walletAddress = process.env.ALTANA_WALLET_ADDRESS?.trim();
  if (!walletAddress || !isAddress(walletAddress)) {
    throw new Error("ALTANA_WALLET_ADDRESS not found in .env.local. Run `pnpm wallet:init` first.");
  }

  const policy = {
    maxPerMissionUsdtRaw: MAX_PER_MISSION_USDT_RAW,
    weeklyCapUsdtRaw: DEFAULT_WEEKLY_CAP_USDT_RAW,
    spentThisWeekUsdtRaw: 0n,
    allowedCorridors: ACTIVE_CORRIDORS,
    treasuryAddress: walletAddress,
    revoked: false,
  };
  const preflight = evaluatePolicyPreFlight({ amountUsdtRaw, recipient, corridor, policy });
  if (!preflight.allowed) throw new Error(`Policy pre-flight rejected (${preflight.code}): ${preflight.reason}`);

  const hygiene = await checkRecipientHygiene({ recipient, treasuryAddress: walletAddress, skipRpc: !execute });
  if (!hygiene.valid) throw new Error(`Recipient hygiene rejected: ${hygiene.blockedReason}`);
  for (const warning of hygiene.warnings) console.warn(`  [WARN] ${warning}`);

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
  const saved = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as { status?: string; session: SerializedSession };
  if (saved.status && saved.status !== "granted") throw new Error("The saved Altana session grant is incomplete.");
  const sessionPk = process.env.ALTANA_SESSION_PRIVATE_KEY as Hex | undefined;
  if (!sessionPk) throw new Error("Missing ALTANA_SESSION_PRIVATE_KEY in .env.local.");

  const session = deserializeSession(saved.session, signerFromPrivateKey(sessionPk));
  if (!isAddress(session.walletAddress) || session.walletAddress.toLowerCase() !== walletAddress.toLowerCase() ||
      !Number.isSafeInteger(session.expiry) || session.expiry * 1_000 <= Date.now()) {
    throw new Error("The saved Altana session is expired or belongs to another wallet.");
  }
  const keyHash = keyHashForSessionOrKey(session);
  const budget = await readSettlementSessionBudget(walletAddress, keyHash, { verifyCallScope: true });
  const onchainPolicy = {
    ...policy,
    ...budget,
    spentThisWeekUsdtRaw: budget.spentThisWeekUsdtRaw + readWeeklyX402Spend(walletAddress),
  };
  const check = evaluatePolicyPreFlight({ amountUsdtRaw, recipient, corridor, policy: onchainPolicy });
  if (!check.allowed) throw new Error(check.reason);

  const client = createCorridorAltanaClient();
  const publicClient = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });

  // 3. Request firm Textile FX quote (with 75s timeout; no inner suffix since Altana appends outer ERC-8021 tag)
  console.log("\nRequesting firm Textile FX RFQ quote...");
  const quote = await requestFirmQuote({
    corridor,
    sellAmountUsdt: amountUsdt,
    taker: walletAddress,
    maxTakerPaysRaw: MAX_PER_MISSION_USDT_RAW,
  });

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

  const pendingPath = reserveWalletSpend(walletAddress, "settlement", missionId);
  try {
    if (readMainnetLedger({ failOnInvalid: true }).settlements.some((proof) => missionId !== "msn-manual" && proof.missionId === missionId)) {
      throw new Error("A confirmed settlement already exists for this mission.");
    }
    const currentBudget = await readSettlementSessionBudget(walletAddress, keyHash);
    const currentCheck = evaluatePolicyPreFlight({
      amountUsdtRaw: BigInt(quote.takerPaysRaw), recipient, corridor,
      policy: {
        ...onchainPolicy, weeklyCapUsdtRaw: currentBudget.weeklyCapUsdtRaw,
        spentThisWeekUsdtRaw: currentBudget.spentThisWeekUsdtRaw + readWeeklyX402Spend(walletAddress),
      },
    });
    if (!currentCheck.allowed) throw new Error(currentCheck.reason);
    assertTextileQuoteFresh(quote);
  } catch (error) {
    fs.unlinkSync(pendingPath);
    throw error;
  }

  console.log(`Executing atomic ${calls.length}-call Altana intent on Celo Mainnet...`);
  const execResult = await client.execute({ session, calls, chainId: CELO.chainId, feeToken: [CELO_CONTRACTS.USDT] });
  const txHash = execResult.transactionHash;
  fs.writeFileSync(pendingPath, JSON.stringify({ missionId, callsId: execResult.callsId, txHash, status: execResult.status }), {
    mode: 0o600,
  });
  if (execResult.status !== "CONFIRMED" || !txHash) {
    throw new Error(`Altana settlement ${execResult.status} (calls ID ${execResult.callsId}${txHash ? `, transaction ${txHash}` : ""}). Check its status before retrying.`);
  }
  console.log(`  CeloScan: ${celoscanTxUrl(txHash)}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 15_000 });
  const token = CORRIDOR_TOKENS[corridor];
  const paid = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs }).some((log) =>
    log.address.toLowerCase() === token.address.toLowerCase() &&
    log.args.from.toLowerCase() === walletAddress.toLowerCase() &&
    log.args.to.toLowerCase() === recipient.toLowerCase() &&
    log.args.value === BigInt(quote.buyAmountRaw),
  );
  if (receipt.status !== "success" || !paid) {
    throw new Error(`Celo receipt ${txHash} does not confirm the expected payout. Check it before retrying.`);
  }

  const humanLocal = formatUnits(BigInt(quote.buyAmountRaw), token.decimals);
  const spentUsdt = formatUnits(BigInt(quote.takerPaysRaw), USDT_DECIMALS);
  const ripio = buildRipioOffRampUrl({ corridor, humanAmount: humanLocal, recipientAddress: recipient });
  const tagVerification = await verifyTx({ client: publicClient, hash: txHash });
  const attributionCodes = tagVerification?.codes ?? [];
  recordMainnetSettlement({
    id: `stl-${Date.now()}`,
    missionId,
    missionTitle,
    testerHandle,
    recipientAddress: recipient,
    corridor,
    usdtSpent: spentUsdt,
    localAmountPaid: `${humanLocal} ${corridor}`,
    txHash,
    rfqId: quote.rfqId,
    attributionTagVerified: attributionCodes.includes(getActiveAttributionTag()),
    attributionCodes,
    ripioUrl: ripio,
    settledAt: new Date().toISOString(),
  });
  fs.unlinkSync(pendingPath);
  console.log(`  Recorded ${humanLocal} ${corridor} payout in data/mainnet-ledger.json.`);
  if (ripio) console.log(`  Ripio Off-Ramp: ${ripio}`);

  try {
    const submit = await submitFirmQuoteTx({ rfqId: quote.rfqId, txHash, claimToken: quote.claimToken });
    console.log(`  Textile /submit: HTTP ${submit.status}`);
  } catch {
    console.warn(`  Textile confirmation request failed after payout ${txHash} was recorded.`);
  }

}

main().catch((err) => {
  console.error("settle-mission failed:", err instanceof Error ? err.message.split("\n", 1)[0] : "Unknown error");
  process.exit(1);
});
