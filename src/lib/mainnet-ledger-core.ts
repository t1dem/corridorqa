import { isAddress, zeroAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import { isTransactionHash, type CorridorSymbol } from "./celo-config";

export interface MainnetSettlementProof {
  id: string;
  missionId: string;
  missionTitle: string;
  testerHandle: string;
  recipientAddress: Address;
  corridor: CorridorSymbol;
  usdtSpent: string;
  localAmountPaid: string;
  txHash: Hex;
  rfqId: string;
  attributionTagVerified: boolean;
  attributionCodes: string[];
  ripioUrl?: string | null;
  x402Receipt?: string;
  settledAt: string;
}

export interface MainnetX402Proof {
  id: string;
  endpoint: string;
  capability: string;
  amountUsdt: string;
  walletAddress?: Address;
  txOrReceipt: string;
  executedAt: string;
}

export interface MainnetLedger {
  schemaVersion: 1;
  network: "celo-mainnet";
  chainId: 42220;
  attributionTag: string;
  altanaWalletAddress: Address;
  erc8004AgentId?: string;
  erc8004TxHash?: Hex;
  sessionGrantTxHash?: Hex;
  sessionKeyId?: Hex;
  sessionKeyHash?: Hex;
  sessionRevokeTxHash?: Hex;
  namedUser: {
    projectName: string;
    builderHandle: string;
    targetUrl: string;
    problemStatement: string;
    outcomeEvidenceUrl?: string;
    outcomeSummary: string;
  };
  settlements: MainnetSettlementProof[];
  x402Calls: MainnetX402Proof[];
  updatedAt: string;
}

const hash = z.custom<Hex>((value) => typeof value === "string" && isTransactionHash(value));
const address = z.custom<Address>((value) => typeof value === "string" && isAddress(value, { strict: false }) && value.toLowerCase() !== zeroAddress);

export const mainnetLedgerSchema = z.object({
  schemaVersion: z.literal(1),
  network: z.literal("celo-mainnet"),
  chainId: z.literal(42220),
  attributionTag: z.string(),
  altanaWalletAddress: address,
  erc8004AgentId: z.string().optional(),
  erc8004TxHash: hash.optional(),
  sessionGrantTxHash: hash.optional(),
  sessionKeyId: hash.optional(),
  sessionKeyHash: hash.optional(),
  sessionRevokeTxHash: hash.optional(),
  namedUser: z.object({
    projectName: z.string(), builderHandle: z.string(), targetUrl: z.string(), problemStatement: z.string(),
    outcomeEvidenceUrl: z.string().optional(), outcomeSummary: z.string(),
  }),
  settlements: z.array(z.object({
    id: z.string(), missionId: z.string(), missionTitle: z.string(), testerHandle: z.string(), recipientAddress: address,
    corridor: z.enum(["wBRL", "cNGN", "IDRX", "wCOP", "wARS"]), usdtSpent: z.string(), localAmountPaid: z.string(),
    txHash: hash, rfqId: z.string(), attributionTagVerified: z.boolean(), attributionCodes: z.array(z.string()),
    ripioUrl: z.string().nullish(), x402Receipt: z.string().optional(), settledAt: z.string(),
  })),
  x402Calls: z.array(z.object({
    id: z.string(), endpoint: z.string(), capability: z.string(), amountUsdt: z.string(), walletAddress: address.optional(),
    txOrReceipt: z.string(), executedAt: z.string(),
  })),
  updatedAt: z.string(),
});

export function createDefaultLedger(): MainnetLedger {
  return {
    schemaVersion: 1,
    network: "celo-mainnet",
    chainId: 42220,
    attributionTag: "celo_15daba53aafd",
    altanaWalletAddress: "0x62bfeAD13858189E62BFE427b0f0b387eEb25450",
    namedUser: {
      projectName: "MiniPay / Celo Mobile Checkout Pilot",
      builderHandle: "Pending Named User onboarding",
      targetUrl: "https://corridorqa.vercel.app",
      problemStatement:
        "Verify real-device mobile checkout rendering, local pricing, and onboarding latency across Brazil, Nigeria, and Indonesia before release.",
      outcomeSummary: "Ready for funded mainnet pilot runs.",
    },
    settlements: [],
    x402Calls: [],
    updatedAt: new Date().toISOString(),
  };
}

export function getConfiguredTreasuryWalletAddress(ledger: MainnetLedger): Address {
  const configured = process.env.ALTANA_WALLET_ADDRESS?.trim();
  return configured && isAddress(configured, { strict: false }) && configured.toLowerCase() !== zeroAddress
    ? configured
    : ledger.altanaWalletAddress;
}
