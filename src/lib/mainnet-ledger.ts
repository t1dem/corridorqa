import { startOfSpendPeriod } from "@altananetwork/sdk";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type Address } from "viem";
import { usdtToRaw } from "./textile-fx";
import {
  createDefaultLedger,
  getConfiguredTreasuryWalletAddress,
  mainnetLedgerSchema,
  type MainnetLedger,
  type MainnetSettlementProof,
  type MainnetX402Proof,
} from "./mainnet-ledger-core";

export { createDefaultLedger } from "./mainnet-ledger-core";
export type { MainnetLedger, MainnetSettlementProof, MainnetX402Proof } from "./mainnet-ledger-core";

const LEDGER_PATH = path.resolve(process.cwd(), "data/mainnet-ledger.json");
const MAX_LEDGER_BYTES = 4 * 1024 * 1024;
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
    return mainnetLedgerSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } finally {
    fs.closeSync(file);
  }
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
  return getConfiguredTreasuryWalletAddress(ledger ?? readMainnetLedger());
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
    const json = `${JSON.stringify(mainnetLedgerSchema.parse(ledger), null, 2)}\n`;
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
