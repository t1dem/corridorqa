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
import { recordMainnetX402Call } from "../src/lib/mainnet-ledger";

export const USEBUY_ENDPOINTS = {
  X_SEARCH: "https://gateway.usebuy.ai/v1/social/x/posts/search",
  CHAINSTACK_CELO: "https://gateway.usebuy.ai/chainstack/celo",
  CENCORI_LLM: "https://gateway.usebuy.ai/cencori/v1/chat/completions",
} as const;

/**
 * Probes a usebuy.ai x402 endpoint for its live 402 payment requirement ($0),
 * or pays and executes via Altana's fetchWithX402 when `--execute` is passed.
 *
 * Usage:
 *   tsx --env-file=.env.local scripts/x402-check.ts --quote
 *   tsx --env-file=.env.local scripts/x402-check.ts --execute
 */
async function main() {
  const execute = process.argv.includes("--execute");
  const targetUrl = USEBUY_ENDPOINTS.CHAINSTACK_CELO;
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_blockNumber",
    params: [],
  });

  if (!execute) {
    const res = await fetch(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    const pr = res.headers.get("payment-required");
    console.log(`usebuy.ai x402 Quote Probe (${targetUrl}) -> HTTP ${res.status}`);
    if (pr) {
      const decoded = JSON.parse(Buffer.from(pr, "base64").toString("utf8")) as {
        resource?: { description?: string };
        accepts?: Array<{ network?: string; amount?: string; asset?: string; payTo?: string }>;
      };
      const celoOpts = (decoded.accepts ?? []).filter((a) => a.network === "eip155:42220");
      console.log(`  Description: ${decoded.resource?.description ?? "usebuy.ai capability"}`);
      console.log(`  Celo Mainnet options: ${JSON.stringify(celoOpts, null, 2)}`);
    } else {
      console.log(await res.text());
    }
    console.log("\nDry-run quote complete ($0 spent). Pass `--execute` once Altana session is funded.");
    return;
  }

  const sessionPath = path.resolve(process.cwd(), "data/session.local.json");
  const sessionPk = process.env.ALTANA_SESSION_PRIVATE_KEY as Hex | undefined;
  if (!fs.existsSync(sessionPath) || !sessionPk) {
    throw new Error("Missing granted session at data/session.local.json or ALTANA_SESSION_PRIVATE_KEY.");
  }

  const saved = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as { session: SerializedSession };
  const session = deserializeSession(saved.session, signerFromPrivateKey(sessionPk));
  const client = createCorridorAltanaClient();

  console.log(`Executing paid usebuy.ai x402 call via Altana session key -> ${targetUrl}`);
  const paidRes = await client.fetchWithX402({
    session,
    url: targetUrl,
    chainId: CELO.chainId,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    },
  });

  console.log(`  HTTP Status: ${paidRes.status}`);
  const receipt = paidRes.headers.get("payment-response") || paidRes.headers.get("x-payment-response");
  if (receipt) console.log(`  x402 Receipt: ${receipt}`);
  console.log(`  Body: ${await paidRes.text()}`);

  if (paidRes.ok) {
    recordMainnetX402Call({
      id: `x402-${Date.now()}`,
      endpoint: targetUrl,
      capability: "chainstack.celo.rpc",
      amountUsdt: "0.01",
      txOrReceipt: receipt ?? `http-${paidRes.status}`,
      executedAt: new Date().toISOString(),
    });
    console.log("  Recorded paid usebuy.ai x402 call in data/mainnet-ledger.json.");
  }
}

main().catch((err) => {
  console.error("x402-check failed:", err);
  process.exit(1);
});
