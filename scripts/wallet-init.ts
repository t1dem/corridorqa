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
  const previous = fs.lstatSync(envPath, { throwIfNoEntry: false });
  if (previous && (!previous.isFile() || previous.isSymbolicLink())) {
    throw new Error(".env.local must be a regular file.");
  }
  const existing = previous ? fs.readFileSync(envPath, "utf8") : "";

  const assigned = new Map(
    Array.from(existing.matchAll(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)[ \t]*=[ \t]*(.*)$/gm), ([, name, value]) => [name, value.trim()]),
  );
  const configuredWallet = assigned.get("ALTANA_WALLET_ADDRESS");
  const hasKeys = assigned.get("ALTANA_ADMIN_PRIVATE_KEY") && assigned.get("ALTANA_SESSION_PRIVATE_KEY");
  if (configuredWallet && hasKeys) {
    fs.chmodSync(envPath, 0o600);
    console.log("Altana wallet already initialized in .env.local.");
    return;
  }
  if (configuredWallet || assigned.get("ALTANA_ADMIN_PRIVATE_KEY") || assigned.get("ALTANA_SESSION_PRIVATE_KEY")) {
    throw new Error(".env.local contains a partial Altana wallet configuration.");
  }

  const adminPrivateKey = generatePrivateKey();
  const sessionPrivateKey = generatePrivateKey();
  const adminSigner = signerFromPrivateKey(adminPrivateKey);
  const client = createCorridorAltanaClient();
  const wallet = await client.createWallet({ signer: adminSigner });

  const lines = [
    existing.trim(),
    assigned.get("CELO_RPC_URL") ? "" : "CELO_RPC_URL=https://forno.celo.org",
    assigned.get("CELO_ATTRIBUTION_TAG") ? "" : `CELO_ATTRIBUTION_TAG=${getActiveAttributionTag()}`,
    `ALTANA_ADMIN_PRIVATE_KEY=${adminPrivateKey}`,
    `ALTANA_SESSION_PRIVATE_KEY=${sessionPrivateKey}`,
    `ALTANA_WALLET_ADDRESS=${wallet.address}`,
  ]
    .filter(Boolean)
    .join("\n");

  const temporary = `${envPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${lines}\n`, { mode: 0o600, flag: "wx" });
  try {
    const current = fs.lstatSync(envPath, { throwIfNoEntry: false });
    if (current?.ino !== previous?.ino || current?.mtimeMs !== previous?.mtimeMs) {
      throw new Error(".env.local changed during wallet initialization.");
    }
    if (previous) fs.renameSync(temporary, envPath);
    else fs.linkSync(temporary, envPath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }

  console.log("Initialized fresh Altana Smart Wallet (0.00 CELO spent — offline counterfactual):");
  console.log(`  Wallet Address:  ${wallet.address}`);
  console.log(`  Attribution Tag: ${getActiveAttributionTag()}`);
  console.log("  Private keys saved locally to .env.local (gitignored, mode 0600).");
}

main().catch((err) => {
  console.error("wallet-init failed:", err);
  process.exit(1);
});
