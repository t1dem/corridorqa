import fs from "node:fs";
import path from "node:path";
import {
  CELO,
  signerFromPrivateKey,
  type SerializedSession,
} from "@altananetwork/sdk";
import type { Hex } from "viem";
import { createCorridorAltanaClient } from "../src/lib/altana-policy";
import { CELO_CONTRACTS, celoscanTxUrl } from "../src/lib/celo-config";
import { updateMainnetLedger } from "../src/lib/mainnet-ledger";

/**
 * 1-Click Altana Session Key Revocation on Celo Mainnet (with --quote dry-run mode).
 *
 * Usage:
 *   tsx --env-file=.env.local scripts/session-revoke.ts --quote
 *   tsx --env-file=.env.local scripts/session-revoke.ts --execute
 */
async function main() {
  const execute = process.argv.includes("--execute");
  if (execute && process.argv.includes("--quote")) throw new Error("Choose one of --execute or --quote.");
  const adminPk = process.env.ALTANA_ADMIN_PRIVATE_KEY as Hex | undefined;
  const sessionPath = path.resolve(process.cwd(), "data/session.local.json");

  if (!adminPk) {
    throw new Error("Missing ALTANA_ADMIN_PRIVATE_KEY in .env.local.");
  }
  if (!fs.existsSync(sessionPath)) {
    throw new Error("No granted session at data/session.local.json to revoke.");
  }

  const saved = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as { session: SerializedSession };
  const adminSigner = signerFromPrivateKey(adminPk);
  const { walletAddress, publicKey } = saved.session;
  if (!/^0x04[a-fA-F0-9]{128}$/.test(publicKey)) throw new Error("Invalid saved Altana session public key.");
  const client = createCorridorAltanaClient();
  const wallet = await client.createWallet({ signer: adminSigner });
  if (walletAddress.toLowerCase() !== wallet.address.toLowerCase()) {
    throw new Error("The saved session belongs to another wallet.");
  }

  const quote = await client.quoteRevokeSession({
    wallet,
    signer: adminSigner,
    session: publicKey,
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
    session: publicKey,
    chainId: CELO.chainId,
    feeToken: [CELO_CONTRACTS.USDT],
  });

  if (res.status !== "revoked") throw new Error("Altana did not confirm full session revocation. Retry using the saved session.");
  console.log(`\nSession Revoked! Status: ${res.status}`);
  if (res.transactionHash) {
    console.log(`  TxHash:   ${res.transactionHash}`);
    console.log(`  CeloScan: ${celoscanTxUrl(res.transactionHash)}`);
    const txHash = res.transactionHash;
    updateMainnetLedger((ledger) => {
      if (ledger.sessionKeyId?.toLowerCase() === res.keyId.toLowerCase()) ledger.sessionRevokeTxHash = txHash;
    });
    console.log("  Recorded revoke tx hash in data/mainnet-ledger.json.");
  }
}

main().catch((err) => {
  console.error("session-revoke failed:", err instanceof Error ? err.message.split("\n", 1)[0] : "Unknown error");
  process.exit(1);
});
