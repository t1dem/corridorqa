import { startOfSpendPeriod } from "@altananetwork/sdk";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isAddress, zeroAddress, type Address, type Hex } from "viem";
import { isTransactionHash, type CorridorSymbol } from "./celo-config";
import { z } from "zod";
import { usdtToRaw } from "./textile-fx";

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

const LEDGER_PATH = path.resolve(process.cwd(), "data/mainnet-ledger.json");
const MAX_LEDGER_BYTES = 4 * 1024 * 1024;
const hash = z.custom<Hex>((value) => typeof value === "string" && isTransactionHash(value));
const address = z.custom<Address>((value) => typeof value === "string" && isAddress(value, { strict: false }) && value.toLowerCase() !== zeroAddress);
const ledgerSchema = z.object({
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

function loadLedger(): MainnetLedger {
  let file: number;
  try {
    file = fs.openSync(LEDGER_PATH, "r");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return createDefaultLedger();
    throw error;
  }
  try {
    const info = fs.fstatSync(file);
    if (!info.isFile() || info.size > MAX_LEDGER_BYTES) throw new Error("Invalid mainnet ledger size.");
    return ledgerSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } finally {
    fs.closeSync(file);
  }
}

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

export function readMainnetLedger(options?: { failOnInvalid?: boolean }): MainnetLedger {
  try {
    return loadLedger();
  } catch (error) {
    if (options?.failOnInvalid) throw error;
    return createDefaultLedger();
  }
}

export function reserveWalletSpend(wallet: Address, action: "settlement" | "x402", reference: string): string {
  const directory = path.resolve(process.cwd(), "wallets");
  const pendingPath = path.join(directory, `spend-${wallet.toLowerCase()}.pending.json`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(pendingPath, JSON.stringify({ action, reference, startedAt: new Date().toISOString() }), {
      flag: "wx", mode: 0o600,
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new Error(`A previous wallet spend needs reconciliation. See ${pendingPath}.`);
    }
    throw error;
  }
  return pendingPath;
}

export function readWeeklyX402Spend(wallet: Address, now = Date.now()): bigint {
  const ledger = readMainnetLedger({ failOnInvalid: true });
  const weekStart = startOfSpendPeriod(Math.floor(now / 1_000), "week") * 1_000;
  return ledger.x402Calls.reduce((spent, call) => {
    const payer = call.walletAddress ?? ledger.altanaWalletAddress;
    return payer.toLowerCase() === wallet.toLowerCase() && Date.parse(call.executedAt) >= weekStart
      ? spent + BigInt(usdtToRaw(call.amountUsdt))
      : spent;
  }, 0n);
}

export function getTreasuryWalletAddress(ledger?: MainnetLedger): Address {
  const configured = process.env.ALTANA_WALLET_ADDRESS?.trim();
  return configured && isAddress(configured, { strict: false }) && configured.toLowerCase() !== zeroAddress
    ? configured
    : (ledger ?? readMainnetLedger()).altanaWalletAddress;
}

export function updateMainnetLedger(update: (ledger: MainnetLedger) => void): MainnetLedger {
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
  const lockPath = `${LEDGER_PATH}.lock`;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 2_000;
  let lock: number;
  while (true) {
    try {
      lock = fs.openSync(lockPath, "wx", 0o600);
      break;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST") || Date.now() >= deadline) {
        throw error;
      }
      Atomics.wait(wait, 0, 0, 25);
    }
  }
  const tmpPath = `${LEDGER_PATH}.${randomUUID()}.tmp`;
  try {
    const ledger = loadLedger();
    update(ledger);
    ledger.updatedAt = new Date().toISOString();
    const json = `${JSON.stringify(ledgerSchema.parse(ledger), null, 2)}\n`;
    if (Buffer.byteLength(json) > MAX_LEDGER_BYTES) throw new Error("Mainnet ledger exceeds its size limit.");
    fs.writeFileSync(tmpPath, json, { encoding: "utf8", flag: "wx" });
    fs.renameSync(tmpPath, LEDGER_PATH);
    return ledger;
  } finally {
    fs.closeSync(lock);
    fs.rmSync(lockPath, { force: true });
    fs.rmSync(tmpPath, { force: true });
  }
}

export function writeMainnetLedger(ledger: MainnetLedger): void {
  updateMainnetLedger((current) => {
    const settlements = new Map(current.settlements.map((proof) => [proof.txHash.toLowerCase(), proof]));
    for (const proof of ledger.settlements) settlements.set(proof.txHash.toLowerCase(), proof);
    const x402 = new Map(current.x402Calls.map((proof) => [proof.txOrReceipt, proof]));
    for (const proof of ledger.x402Calls) x402.set(proof.txOrReceipt, proof);
    Object.assign(current, ledger, { settlements: [...settlements.values()], x402Calls: [...x402.values()] });
  });
}

export function recordMainnetSettlement(proof: MainnetSettlementProof): MainnetLedger {
  return updateMainnetLedger((ledger) => {
    const exists = ledger.settlements.some((s) => s.txHash.toLowerCase() === proof.txHash.toLowerCase());
    if (!exists) ledger.settlements.unshift(proof);
  });
}

export function recordMainnetX402Call(proof: MainnetX402Proof): MainnetLedger {
  return updateMainnetLedger((ledger) => {
    if (!ledger.x402Calls.some((call) => call.txOrReceipt === proof.txOrReceipt)) ledger.x402Calls.unshift(proof);
  });
}
