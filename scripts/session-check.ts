import fs from "node:fs";
import path from "node:path";
import { CELO, getKeys, keyHashForSessionOrKey, type SerializedSession } from "@altananetwork/sdk";
import { createPublicClient, encodeFunctionData, erc20Abi, http, isAddress, type Hex } from "viem";
import { createCorridorAltanaClient } from "../src/lib/altana-policy";
import { CELO_CONTRACTS, CELO_RPC_OPTIONS, CELO_RPC_URL } from "../src/lib/celo-config";
import { restoreSettlementSession } from "../src/lib/settlement";

/**
 * Can the agent still pay? Reads the saved session key's status from the wallet's Keystore on Celo
 * and asks the Altana relay to price the first call of every payout (USD₮.approve to the Textile
 * reactor, amount 0). Nothing is sent and nothing is spent. Run it before and after
 * `pnpm session:revoke -- --execute` to see a revoked key stop the agent.
 *
 * Usage:
 *   tsx --env-file=.env.local scripts/session-check.ts
 */
const TEXTILE_REACTOR = "0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3";

async function main() {
  const walletAddress = process.env.ALTANA_WALLET_ADDRESS?.trim();
  const sessionPk = process.env.ALTANA_SESSION_PRIVATE_KEY as Hex | undefined;
  if (!walletAddress || !isAddress(walletAddress)) throw new Error("ALTANA_WALLET_ADDRESS not found in .env.local.");
  if (!sessionPk) throw new Error("Missing ALTANA_SESSION_PRIVATE_KEY in .env.local.");
  const saved = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "data/session.local.json"), "utf8")) as { session: SerializedSession };
  const session = restoreSettlementSession(saved.session, sessionPk, walletAddress);
  const keyHash = keyHashForSessionOrKey(session);

  const rpc = createPublicClient({ transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });
  const { keyHashes } = await getKeys(rpc, walletAddress);
  const registered = keyHashes.some((hash) => hash.toLowerCase() === keyHash.toLowerCase());
  console.log(`Agent wallet  ${walletAddress}`);
  console.log(`Session key   ${keyHash}`);
  console.log(`Keystore      ${registered ? "registered" : "NOT registered (revoked)"}`);

  const call = {
    to: CELO_CONTRACTS.USDT,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [TEXTILE_REACTOR, 0n] }),
  };
  try {
    await createCorridorAltanaClient().quoteExecute({ session, calls: [call], chainId: CELO.chainId, feeToken: [CELO_CONTRACTS.USDT] });
    console.log("Payout call   ALLOWED (priced by the relay, not sent)");
  } catch (error) {
    console.log(`Payout call   STOPPED: ${error instanceof Error ? error.message.split("\n", 1)[0] : String(error)}`);
  }
}

main().catch((err) => {
  console.error("session-check failed:", err instanceof Error ? err.message.split("\n", 1)[0] : "Unknown error");
  process.exit(1);
});
