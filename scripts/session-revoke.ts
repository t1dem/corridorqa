import fs from "node:fs";
import path from "node:path";
import {
  CELO,
  deserializeSession,
  signerFromPrivateKey,
  type SerializedSession,
} from "@altananetwork/sdk";
import type { Hex } from "viem";
import { createCorridorAltanaClient } from "../src/lib/altana-policy";
import { CELO_CONTRACTS, celoscanTxUrl } from "../src/lib/celo-config";
import { readMainnetLedger, writeMainnetLedger } from "../src/lib/mainnet-ledger";

/**
 * 1-Click Altana Session Key Revocation on Celo Mainnet (with --quote dry-run mode).
 *
 * Usage:
 *   tsx --env-file=.env.local scripts/session-revoke.ts --quote
 *   tsx --env-file=.env.local scripts/session-revoke.ts --execute
 */
async function main() {
  const execute = process.argv.includes("--execute");
  const adminPk = process.env.ALTANA_ADMIN_PRIVATE_KEY as Hex | undefined;
  const sessionPk = process.env.ALTANA_SESSION_PRIVATE_KEY as Hex | undefined;
  const sessionPath = path.resolve(process.cwd(), "data/session.local.json");

  if (!adminPk || !sessionPk) {
    throw new Error("Missing ALTANA_ADMIN_PRIVATE_KEY or ALTANA_SESSION_PRIVATE_KEY in .env.local.");
  }
  if (!fs.existsSync(sessionPath)) {
    throw new Error("No granted session at data/session.local.json to revoke.");
  }

  const saved = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as { session: SerializedSession };
  const adminSigner = signerFromPrivateKey(adminPk);
  const session = deserializeSession(saved.session, signerFromPrivateKey(sessionPk));
  const client = createCorridorAltanaClient();
  const wallet = await client.createWallet({ signer: adminSigner });

  const quote = await client.quoteRevokeSession({
    wallet,
    signer: adminSigner,
    session,
    chainId: CELO.chainId,
    feeToken: [CELO_CONTRACTS.USDT],
  });

  console.log("Revoke Session Quote:");
  console.log(JSON.stringify(quote, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));

  if (!execute) {
    console.log("\nDry-run quote complete ($0 spent). Pass `--execute` to broadcast revokeSession on Celo Mainnet.");
    return;
  }

  const res = await client.revokeSession({
    wallet,
    signer: adminSigner,
    session,
    chainId: CELO.chainId,
    feeToken: [CELO_CONTRACTS.USDT],
  });

  console.log(`\nSession Revoked! Status: ${res.status}`);
  if (res.transactionHash) {
    console.log(`  TxHash:   ${res.transactionHash}`);
    console.log(`  CeloScan: ${celoscanTxUrl(res.transactionHash)}`);
    const ledger = readMainnetLedger();
    ledger.sessionRevokeTxHash = res.transactionHash;
    writeMainnetLedger(ledger);
    console.log("  Recorded revoke tx hash in data/mainnet-ledger.json.");
  }
}

main().catch((err) => {
  console.error("session-revoke failed:", err);
  process.exit(1);
});
