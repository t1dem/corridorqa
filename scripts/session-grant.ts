import fs from "node:fs";
import path from "node:path";
import {
  CELO,
  serializeSession,
  signerFromPrivateKey,
} from "@altananetwork/sdk";
import { parseUnits, type Hex } from "viem";
import {
  buildCorridorSessionPermissions,
  createCorridorAltanaClient,
  readOnchainTreasuryProof,
} from "../src/lib/altana-policy";
import {
  ACTIVE_CORRIDORS,
  CELO_CONTRACTS,
  USDT_DECIMALS,
  getActiveAttributionTag,
} from "../src/lib/celo-config";
import { readMainnetLedger, writeMainnetLedger } from "../src/lib/mainnet-ledger";

/**
 * Grants a bounded Altana session key on Celo Mainnet (or quotes fees with --quote at $0 cost).
 *
 * Usage:
 *   tsx --env-file=.env.local scripts/session-grant.ts --quote
 *   tsx --env-file=.env.local scripts/session-grant.ts --execute --weekly-cap 10
 */
async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const capIdx = args.indexOf("--weekly-cap");
  const weeklyCapUsdt = capIdx >= 0 && args[capIdx + 1] ? args[capIdx + 1] : "10.00";

  const adminPk = process.env.ALTANA_ADMIN_PRIVATE_KEY as Hex | undefined;
  const sessionPk = process.env.ALTANA_SESSION_PRIVATE_KEY as Hex | undefined;

  if (!adminPk || !sessionPk) {
    throw new Error("Missing ALTANA_ADMIN_PRIVATE_KEY or ALTANA_SESSION_PRIVATE_KEY. Run `pnpm wallet:init` first.");
  }

  const client = createCorridorAltanaClient();
  const adminSigner = signerFromPrivateKey(adminPk);
  const sessionSigner = signerFromPrivateKey(sessionPk);
  const wallet = await client.createWallet({ signer: adminSigner });

  const permissions = buildCorridorSessionPermissions({
    weeklyCapUsdtRaw: parseUnits(weeklyCapUsdt, USDT_DECIMALS),
    corridors: ACTIVE_CORRIDORS,
  });

  const expiry = Math.floor(Date.now() / 1000) + 14 * 24 * 60 * 60; // 14 days
  const treasury = await readOnchainTreasuryProof(wallet.address);

  console.log("\nCorridorQA — Altana Session Key Grant");
  console.log(`  Wallet:          ${wallet.address}`);
  console.log(`  Attribution Tag: ${getActiveAttributionTag()}`);
  console.log(`  Onchain Balance: ${treasury.usdtBalance} USD₮ | ${treasury.celoBalance} CELO`);
  console.log(`  Weekly Cap:      $${weeklyCapUsdt} USD₮ (allowlist: USD₮ approve + Textile Reactor + 5 corridor tokens)`);

  const quote = await client.quoteGrantSession({
    wallet,
    signer: adminSigner,
    sessionSigner,
    permissions,
    expiry,
    chainId: CELO.chainId,
    feeToken: [CELO_CONTRACTS.USDT],
  });

  console.log("\nRelay Quote (0.00 spent):");
  console.log(JSON.stringify(quote, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));

  if (!execute) {
    console.log("\nDry-run quote complete ($0 spent). Pass `--execute` once wallet is funded to broadcast on Celo Mainnet.");
    return;
  }

  console.log("\nBroadcasting grantSession + automatic ERC-8004 identity registration on Celo Mainnet...");
  const result = await client.grantSession({
    wallet,
    signer: adminSigner,
    sessionSigner,
    permissions,
    expiry,
    chainId: CELO.chainId,
    feeToken: [CELO_CONTRACTS.USDT],
  });

  const serialized = serializeSession(result);
  const outPath = path.resolve(process.cwd(), "data/session.local.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        walletAddress: wallet.address,
        attributionTag: getActiveAttributionTag(),
        weeklyCapUsdt,
        grantedAt: new Date().toISOString(),
        transactionHash: result.transactionHash,
        keyId: result.keyId,
        keyHash: result.keyHash,
        status: result.status,
        session: serialized,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  const ledger = readMainnetLedger();
  ledger.altanaWalletAddress = wallet.address;
  ledger.attributionTag = getActiveAttributionTag();
  if (result.transactionHash) ledger.sessionGrantTxHash = result.transactionHash;
  ledger.sessionKeyId = result.keyId;
  ledger.sessionKeyHash = result.keyHash;
  writeMainnetLedger(ledger);

  console.log("\nSession Granted!");
  console.log(`  Status: ${result.status}`);
  console.log(`  TxHash: ${result.transactionHash ?? "see legs"}`);
  console.log(`  Saved locally to data/session.local.json (gitignored) & updated data/mainnet-ledger.json.`);
}

main().catch((err) => {
  console.error("session-grant failed:", err);
  process.exit(1);
});
