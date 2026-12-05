import { CELO, signerFromPrivateKey } from "@altananetwork/sdk";
import { encodeFunctionData, erc20Abi, formatUnits, isAddress, parseUnits, type Address, type Hex } from "viem";
import { createCorridorAltanaClient, readOnchainTreasuryProof } from "../src/lib/altana-policy";
import { CELO_CONTRACTS } from "../src/lib/celo-config";

const USDT_DECIMALS = 6;

/**
 * Moves USD₮ above a small float from the payout wallet to the client deposit wallet. The payout wallet's
 * session key lives on the server, so whatever sits there is what a leaked key could lose.
 * Signs with the admin key, never the session key. Quotes only unless --execute is passed.
 *
 * Usage:
 *   tsx --env-file=.env.local scripts/float-sweep.ts --keep 20
 *   tsx --env-file=.env.local scripts/float-sweep.ts --keep 20 --execute
 */
async function main() {
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const keepIndex = args.indexOf("--keep");
  if (keepIndex !== -1 && !args[keepIndex + 1]) throw new Error("Provide a USD₮ amount after --keep.");
  const keepUnits = parseUnits(keepIndex === -1 ? "20" : args[keepIndex + 1], USDT_DECIMALS);
  if (keepUnits < 0n) throw new Error("--keep must not be negative.");

  const adminKey = process.env.ALTANA_ADMIN_PRIVATE_KEY as Hex | undefined;
  const payoutWallet = process.env.ALTANA_WALLET_ADDRESS?.trim();
  const depositWallet = process.env.CLIENT_DEPOSIT_ADDRESS?.trim();
  if (!adminKey) throw new Error("Missing ALTANA_ADMIN_PRIVATE_KEY.");
  if (!payoutWallet || !isAddress(payoutWallet)) throw new Error("ALTANA_WALLET_ADDRESS is missing or invalid.");
  if (!depositWallet || !isAddress(depositWallet)) throw new Error("CLIENT_DEPOSIT_ADDRESS is missing or invalid.");
  if (depositWallet.toLowerCase() === payoutWallet.toLowerCase()) {
    throw new Error("CLIENT_DEPOSIT_ADDRESS must be a different wallet from ALTANA_WALLET_ADDRESS.");
  }

  const client = createCorridorAltanaClient();
  const signer = signerFromPrivateKey(adminKey);
  const wallet = await client.createWallet({ signer });
  if (wallet.address.toLowerCase() !== payoutWallet.toLowerCase()) {
    throw new Error("ALTANA_ADMIN_PRIVATE_KEY does not match ALTANA_WALLET_ADDRESS.");
  }

  const proof = await readOnchainTreasuryProof(wallet.address);
  const balanceUnits = BigInt(proof.usdtBalanceRaw);
  const sweepUnits = balanceUnits - keepUnits;
  console.log(`Payout wallet ${wallet.address}: ${proof.usdtBalance} USD₮`);
  console.log(`Keep ${formatUnits(keepUnits, USDT_DECIMALS)} USD₮ as the float (the relay fee also comes out of it).`);
  if (sweepUnits <= 0n) {
    console.log("Nothing above the float. Nothing to move.");
    return;
  }
  console.log(`Move ${formatUnits(sweepUnits, USDT_DECIMALS)} USD₮ to the deposit wallet ${depositWallet}`);

  const intent = {
    wallet, signer, chainId: CELO.chainId, feeToken: [CELO_CONTRACTS.USDT],
    calls: [{
      to: CELO_CONTRACTS.USDT,
      data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [depositWallet as Address, sweepUnits] }),
    }],
  };
  const quote = await client.quoteExecute(intent);
  console.log(JSON.stringify(quote, (_, value) => typeof value === "bigint" ? value.toString() : value, 2));
  if (!execute) {
    console.log("\nQuote only, nothing sent. Add --execute to move the money.");
    return;
  }
  const result = await client.execute(intent);
  console.log(`\nSent. Transaction: ${result.transactionHash ?? "see the relay status"}`);
}

main().catch((error) => {
  console.error("float-sweep failed:", error instanceof Error ? error.message.split("\n", 1)[0] : "Unknown error");
  process.exit(1);
});
