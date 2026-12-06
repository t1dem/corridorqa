import fs from "node:fs";
import path from "node:path";
import {
  CELO,
  serializeSession,
  signerFromPrivateKey,
} from "@altananetwork/sdk";
import { isAddress, type Hex } from "viem";
import {
  buildCorridorSessionPermissions,
  createCorridorAltanaClient,
  DEFAULT_SESSION_EXPIRY_DAYS,
  DEFAULT_WEEKLY_CAP_USDT,
  readOnchainTreasuryProof,
} from "../src/lib/altana-policy";
import {
  ACTIVE_CORRIDORS,
  CELO_CONTRACTS,
  getActiveAttributionTag,
} from "../src/lib/celo-config";
import { updateMainnetLedger } from "../src/lib/mainnet-ledger";
import { usdtToRaw } from "../src/lib/textile-fx";

/**
 * Grants a bounded Altana session key on Celo Mainnet (or quotes fees with --quote at $0 cost).
 *
 * Usage:
 *   tsx --env-file=.env.local scripts/session-grant.ts --quote
 *   tsx --env-file=.env.local scripts/session-grant.ts --execute --weekly-cap 10 --expiry-days 7
 */
async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const capIdx = args.indexOf("--weekly-cap");
  if (execute && args.includes("--quote")) throw new Error("Choose one of --execute or --quote.");
  if (capIdx !== -1 && (capIdx !== args.lastIndexOf("--weekly-cap") || !args[capIdx + 1])) {
    throw new Error("Provide exactly one value for --weekly-cap.");
  }
  const weeklyCapUsdt = capIdx === -1 ? DEFAULT_WEEKLY_CAP_USDT.toFixed(2) : args[capIdx + 1];
  const expiryIdx = args.indexOf("--expiry-days");
  if (expiryIdx !== -1 && (expiryIdx !== args.lastIndexOf("--expiry-days") || !args[expiryIdx + 1])) {
    throw new Error("Provide exactly one value for --expiry-days.");
  }
  const expiryDays = Number(expiryIdx === -1 ? DEFAULT_SESSION_EXPIRY_DAYS : args[expiryIdx + 1]);
  if (!Number.isInteger(expiryDays) || expiryDays < 1 || expiryDays > 90) {
    throw new Error("--expiry-days must be an integer between 1 and 90.");
  }

  const adminPk = process.env.ALTANA_ADMIN_PRIVATE_KEY as Hex | undefined;
  const sessionPk = process.env.ALTANA_SESSION_PRIVATE_KEY as Hex | undefined;

  if (!adminPk || !sessionPk) {
    throw new Error("Missing ALTANA_ADMIN_PRIVATE_KEY or ALTANA_SESSION_PRIVATE_KEY. Run `pnpm wallet:init` first.");
  }

  const permissions = buildCorridorSessionPermissions({
    weeklyCapUsdtRaw: BigInt(usdtToRaw(weeklyCapUsdt)),
    corridors: ACTIVE_CORRIDORS,
  });
  const client = createCorridorAltanaClient();
  const adminSigner = signerFromPrivateKey(adminPk);
  const sessionSigner = signerFromPrivateKey(sessionPk);
  const wallet = await client.createWallet({ signer: adminSigner });

  const configuredWallet = process.env.ALTANA_WALLET_ADDRESS?.trim();
  if (configuredWallet && (!isAddress(configuredWallet) || configuredWallet.toLowerCase() !== wallet.address.toLowerCase())) {
    throw new Error("ALTANA_ADMIN_PRIVATE_KEY does not match ALTANA_WALLET_ADDRESS.");
  }
  if (adminSigner.publicKey.toLowerCase() === sessionSigner.publicKey.toLowerCase()) {
    throw new Error("The treasury admin and settlement session require separate keys.");
  }

  const expiry = Math.floor(Date.now() / 1000) + expiryDays * 24 * 60 * 60;
  const treasury = await readOnchainTreasuryProof(wallet.address);

  console.log("\nCorridorQA — Altana Session Key Grant");
  console.log(`  Wallet:          ${wallet.address}`);
  console.log(`  Attribution Tag: ${getActiveAttributionTag()}`);
  console.log(`  Onchain Balance: ${treasury.usdtBalance} USD₮ | ${treasury.celoBalance} CELO`);
  console.log(`  Weekly Cap:      $${weeklyCapUsdt} USD₮ (allowlist: USD₮ approve + Textile Reactor + 5 corridor tokens)`);
  console.log(`  Expiry:          ${expiryDays} day(s), until ${new Date(expiry * 1000).toISOString().slice(0, 10)}`);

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

  if (!quote.complete || quote.balances.some((entry) => !entry.sufficient)) {
    throw new Error("Altana grant quote is incomplete or the wallet lacks funds.");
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

  const accountConfirmed = result.legs.some((leg) =>
    leg.kind === "account" && leg.chainId === CELO.chainId && leg.status === "CONFIRMED",
  );
  if (result.status !== "granted" && !accountConfirmed) throw new Error("Altana did not confirm the session grant.");
  const serialized = serializeSession(result);
  const outPath = path.resolve(process.cwd(), "data/session.local.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const temporary = `${outPath}.${process.pid}.tmp`;
  fs.writeFileSync(
    temporary,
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
    { mode: 0o600, flag: "wx" },
  );
  fs.renameSync(temporary, outPath);
  if (result.status !== "granted") {
    throw new Error("The account authorized the session but its grant is incomplete. Saved the public key for revocation.");
  }

  const identity = result.agentIdentities?.find((entry) => entry.chainId === CELO.chainId && entry.status === "registered");
  updateMainnetLedger((ledger) => {
    ledger.altanaWalletAddress = wallet.address;
    ledger.attributionTag = getActiveAttributionTag();
    ledger.sessionGrantTxHash = result.transactionHash;
    ledger.sessionKeyId = result.keyId;
    ledger.sessionKeyHash = result.keyHash;
    ledger.sessionRevokeTxHash = undefined;
    if (identity?.status === "registered") {
      ledger.erc8004AgentId = identity.agentId;
      ledger.erc8004TxHash = identity.transactionHash;
    }
  });

  console.log("\nSession Granted!");
  console.log(`  Status: ${result.status}`);
  console.log(`  TxHash: ${result.transactionHash ?? "see legs"}`);
  console.log(`  Saved locally to data/session.local.json (gitignored) & updated data/mainnet-ledger.json.`);
}

main().catch((err) => {
  console.error("session-grant failed:", err instanceof Error ? err.message.split("\n", 1)[0] : "Unknown error");
  process.exit(1);
});
