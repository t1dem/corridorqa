import fs from "node:fs";
import path from "node:path";
import { signerFromPrivateKey } from "@altananetwork/sdk";
import { generatePrivateKey } from "viem/accounts";
import { createCorridorAltanaClient } from "../src/lib/altana-policy";
import { getActiveAttributionTag } from "../src/lib/celo-config";

/**
 * Generates a fresh offline Altana Smart Wallet (admin + session keypairs) with $0 spent.
 * Saves keys ONLY to gitignored `.env.local` if not already present.
 */
async function main() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";

  if (existing.includes("ALTANA_WALLET_ADDRESS=0x")) {
    const match = existing.match(/ALTANA_WALLET_ADDRESS=(0x[a-fA-F0-9]{40})/);
    console.log(`Altana wallet already initialized in .env.local: ${match?.[1]}`);
    return;
  }

  const adminPrivateKey = generatePrivateKey();
  const sessionPrivateKey = generatePrivateKey();
  const adminSigner = signerFromPrivateKey(adminPrivateKey);
  const client = createCorridorAltanaClient();
  const wallet = await client.createWallet({ signer: adminSigner });

  const lines = [
    existing.trim(),
    existing.includes("CELO_RPC_URL=") ? "" : "CELO_RPC_URL=https://forno.celo.org",
    existing.includes("CELO_ATTRIBUTION_TAG=") ? "" : `CELO_ATTRIBUTION_TAG=${getActiveAttributionTag()}`,
    `ALTANA_ADMIN_PRIVATE_KEY=${adminPrivateKey}`,
    `ALTANA_SESSION_PRIVATE_KEY=${sessionPrivateKey}`,
    `ALTANA_WALLET_ADDRESS=${wallet.address}`,
  ]
    .filter(Boolean)
    .join("\n");

  fs.writeFileSync(envPath, `${lines}\n`, { mode: 0o600 });

  console.log("Initialized fresh Altana Smart Wallet (0.00 CELO spent — offline counterfactual):");
  console.log(`  Wallet Address:  ${wallet.address}`);
  console.log(`  Attribution Tag: ${getActiveAttributionTag()}`);
  console.log("  Private keys saved locally to .env.local (gitignored, mode 0600).");
}

main().catch((err) => {
  console.error("wallet-init failed:", err);
  process.exit(1);
});
