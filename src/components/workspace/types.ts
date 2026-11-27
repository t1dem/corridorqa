import type { CheckItem, Market } from "../model";

export interface MissionView {
  id: string;
  title: string;
  market: Market;
  targetUrl: string;
  rewardUsdt: string;
  localAmount: string;
  code: string;
  checks: number;
  expires: string;
}

export interface RailsView {
  walletAddress: string;
  usdtBalance?: string;
  celoBalance?: string;
  perMissionCap: string;
  weeklyCap: string;
  spentThisWeek: string;
  revoked: boolean;
  /** null while the Textile scan is still running. */
  liveCorridors: number | null;
  attribution: string;
  x402Price?: string | null;
}

export interface CorridorView {
  market: Market;
  amount?: string;
  /** null = still loading */
  live: boolean | null;
}

export interface WorkspaceData {
  checks: CheckItem[];
  missions: MissionView[];
  rails: RailsView;
  corridors: CorridorView[];
  loading: boolean;
  error?: string;
}

export type View =
  | { name: "inbox"; market?: Market["code"] }
  | { name: "check"; id: string }
  | { name: "missions" }
  | { name: "settings" };
