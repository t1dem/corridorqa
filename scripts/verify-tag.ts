import { fromDataSuffix, toDataSuffix, verifyTx } from "@celo/attribution-tags";
import { createPublicClient, http } from "viem";
import { celo } from "viem/chains";
import {
  CELO_RPC_URL,
  CELO_RPC_OPTIONS,
  isTransactionHash,
  REPO_SLUG,
  getActiveAttributionTag,
} from "../src/lib/celo-config";
import { getExpectedRepoTag } from "../src/lib/celo-attribution";

async function main() {
  const expected = getExpectedRepoTag();
  const active = getActiveAttributionTag();
  console.log(`Repo slug:            ${REPO_SLUG}`);
  console.log(`codeFromRepo() tag:   ${expected}`);
  console.log(`Active tag:           ${active}`);
  console.log(`Matches codeFromRepo: ${expected === active ? "YES" : "CUSTOM (Loops House override)"}`);

  const suffix = toDataSuffix(["altana", "corridorqa", active]);
  const decoded = fromDataSuffix(suffix);
  console.log(`ERC-8021 suffix:      ${suffix}`);
  console.log(`Decoded codes:        ${JSON.stringify(decoded)}`);

  const txHash = process.argv[2];
  if (txHash) {
    if (!isTransactionHash(txHash)) throw new Error("Provide a valid Celo transaction hash.");
    const client = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });
    const result = await verifyTx({ client, hash: txHash });
    console.log(`\nOnchain verifyTx(${txHash}):`);
    console.log(JSON.stringify(result, null, 2));
  }
}

main().catch((err) => {
  console.error("verify-tag failed:", err);
  process.exit(1);
});
