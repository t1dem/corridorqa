import fs from "node:fs";
import path from "node:path";
import type { Address } from "viem";
import { type CorridorSymbol } from "./celo-config";
import { generateMissionNonce, type VerificationVerdict } from "./fraud-verifier";
import { readMainnetLedger } from "./mainnet-ledger";

export interface GeoQaMission {
  id: string;
  title: string;
  builderName: string;
  builderHandle: string;
  targetUrl: string;
  targetCountryCode: "BR" | "NG" | "ID" | "CO" | "AR";
  corridor: CorridorSymbol;
  checklistPrompt: string;
  rewardUsdt: string; // e.g. "1.20"
  nonce: string;
  expiresAt: string;
  status: "OPEN" | "VERIFIED_PAID" | "NEEDS_RETEST";
  createdAt: string;
}

export interface SubmissionRecord {
  id: string;
  missionId: string;
  testerHandle: string;
  testerWallet: Address;
  corridor: CorridorSymbol;
  testerNotes: string;
  countryCode?: string;
  asnOrg?: string;
  verdict: VerificationVerdict;
  policyAllowed: boolean;
  policyCode: string;
  policyReason: string;
  txHash?: string;
  localAmountPaid?: string;
  ripioUrl?: string | null;
  x402CheckReceipt?: string;
  createdAt: string;
}

export interface StoreState {
  policy: {
    maxPerMissionUsdt: string;
    weeklyCapUsdt: string;
    spentThisWeekUsdt: string;
    revoked: boolean;
    revokeTxHash?: string;
  };
  namedUser: {
    projectName: string;
    builderHandle: string;
    problemStatement: string;
    outcomeStatus: string;
  };
  missions: GeoQaMission[];
  submissions: SubmissionRecord[];
  proofHashes: string[];
}

const DATA_DIR = path.resolve(process.cwd(), "data");
const STORE_PATH = path.join(DATA_DIR, "store.json");

function createInitialStore(): StoreState {
  const in48h = new Date(Date.now() + 48 * 60 * 60_000).toISOString();
  const now = new Date().toISOString();

  return {
    policy: {
      maxPerMissionUsdt: "2.00",
      weeklyCapUsdt: "10.00",
      spentThisWeekUsdt: "0.00",
      revoked: false,
    },
    namedUser: {
      projectName: "MiniPay / Celo Mobile Checkout Pilot",
      builderHandle: "Pending Named User onboarding (Day 2)",
      problemStatement:
        "Verify real-device mobile checkout rendering, local currency pricing, and onboarding flow across Brazil, Nigeria, and Indonesia before release.",
      outcomeStatus: "Active — recruiting live Celo/MiniPay pilot builders & testers",
    },
    missions: [
      {
        id: "msn-br-01",
        title: "Verify Mobile BRL Checkout & Pix Rendering (Sao Paulo)",
        builderName: "Celo Pilot Mini-App",
        builderHandle: "@celo_builder",
        targetUrl: "https://corridorqa.vercel.app",
        targetCountryCode: "BR",
        corridor: "wBRL",
        checklistPrompt:
          "Open target URL on a mobile phone in Brazil, enter the mission nonce in the search/check field, and report currency formatting + checkout CTA rendering.",
        rewardUsdt: "1.20",
        nonce: generateMissionNonce(),
        expiresAt: in48h,
        status: "OPEN",
        createdAt: now,
      },
      {
        id: "msn-ng-02",
        title: "Verify Mobile Onboarding Latency & NGN Flow (Lagos)",
        builderName: "Celo Pilot Mini-App",
        builderHandle: "@celo_builder",
        targetUrl: "https://corridorqa.vercel.app",
        targetCountryCode: "NG",
        corridor: "cNGN",
        checklistPrompt:
          "Test onboarding load time on mobile network in Nigeria, display the one-time nonce in-frame, and confirm wallet connect button visibility.",
        rewardUsdt: "1.20",
        nonce: generateMissionNonce(),
        expiresAt: in48h,
        status: "OPEN",
        createdAt: now,
      },
      {
        id: "msn-id-03",
        title: "Verify Mobile Localization & IDR Display (Jakarta)",
        builderName: "Celo Pilot Mini-App",
        builderHandle: "@celo_builder",
        targetUrl: "https://corridorqa.vercel.app",
        targetCountryCode: "ID",
        corridor: "IDRX",
        checklistPrompt:
          "Inspect mobile checkout screen in Indonesia with the mission nonce visible and report any layout overflow or missing Indonesian translations.",
        rewardUsdt: "1.20",
        nonce: generateMissionNonce(),
        expiresAt: in48h,
        status: "OPEN",
        createdAt: now,
      },
    ],
    submissions: [],
    proofHashes: [],
  };
}

let memoryStore: StoreState | null = null;

export function readStore(): StoreState {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const fresh = JSON.parse(fs.readFileSync(STORE_PATH, "utf8")) as StoreState;
      memoryStore = fresh;
      return fresh;
    }
  } catch {
    // Fallback to in-memory store if disk read fails
  }
  if (memoryStore) return memoryStore;
  memoryStore = createInitialStore();
  saveStore(memoryStore);
  return memoryStore;
}

export function saveStore(state: StoreState): void {
  memoryStore = state;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmpPath, STORE_PATH);
  } catch {
    // On read-only serverless environments (e.g. Vercel), retain in-memory state cleanly
  }
}

export function getTreasuryWalletAddress(): Address {
  const configured = process.env.ALTANA_WALLET_ADDRESS?.trim();
  if (configured && configured.startsWith("0x") && configured.length === 42) {
    return configured as Address;
  }
  return readMainnetLedger().altanaWalletAddress;
}
