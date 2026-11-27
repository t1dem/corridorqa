import fs from "node:fs";
import path from "node:path";
import type { Address, Hex } from "viem";
import type { CorridorSymbol } from "./celo-config";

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

const LEDGER_PATH = path.resolve(process.cwd(), "data/mainnet-ledger.json");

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

export function readMainnetLedger(): MainnetLedger {
  try {
    if (fs.existsSync(LEDGER_PATH)) {
      return JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8")) as MainnetLedger;
    }
  } catch {
    // Fallback to default structure
  }
  return createDefaultLedger();
}

export function writeMainnetLedger(ledger: MainnetLedger): void {
  const next: MainnetLedger = {
    ...ledger,
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
  const tmpPath = `${LEDGER_PATH}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, LEDGER_PATH);
}

export function recordMainnetSettlement(proof: MainnetSettlementProof): MainnetLedger {
  const ledger = readMainnetLedger();
  const exists = ledger.settlements.some((s) => s.txHash.toLowerCase() === proof.txHash.toLowerCase());
  if (!exists) {
    ledger.settlements.unshift(proof);
  }
  writeMainnetLedger(ledger);
  return ledger;
}

export function recordMainnetX402Call(proof: MainnetX402Proof): MainnetLedger {
  const ledger = readMainnetLedger();
  ledger.x402Calls.unshift(proof);
  writeMainnetLedger(ledger);
  return ledger;
}
