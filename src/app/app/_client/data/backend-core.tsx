"use client";

import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import type { CountryCode, TaskRequirements } from "@/lib/tester-product";
import type { TaskMeta } from "./product";

export type Me = NonNullable<FunctionReturnType<typeof api.users.me>>;
export type TaskSummary = FunctionReturnType<typeof api.tasks.listMine>[number];
export type TaskDetail = FunctionReturnType<typeof api.tasks.getMineById>;
export type Submission = TaskDetail["submissions"][number];
export type Policy = FunctionReturnType<typeof api.walletPolicies.getMine>;
export type ClientBalance = FunctionReturnType<typeof api.clientLedger.balance>;
export type LedgerEntry = FunctionReturnType<typeof api.clientLedger.history>[number];
export type WalletLinkChallenge = FunctionReturnType<typeof api.walletLinks.requestChallenge>;
export type WalletLinkSignature = FunctionArgs<typeof api.celoDeposits.verifyWalletLink>;
export type WalletLinkResult = FunctionReturnType<typeof api.celoDeposits.verifyWalletLink>;
export type DepositCheck = FunctionReturnType<typeof api.celoDeposits.checkMyDeposit>;
export type Payout = FunctionReturnType<typeof api.payouts.listMine>[number];
export type CreateTaskArgs = FunctionArgs<typeof api.tasks.create>;
export type ReviewArgs = FunctionArgs<typeof api.submissions.reviewByOwner>;
export type UpdatePolicyArgs = FunctionArgs<typeof api.walletPolicies.updateMine>;
export type UpdateProfileArgs = FunctionArgs<typeof api.users.updateProfile>;
export type LiveCheckReport = FunctionReturnType<typeof api.tasks.listCheckReports>[number];
export type TelegramStatus = NonNullable<FunctionReturnType<typeof api.telegram.status>>;
export type TelegramLink = FunctionReturnType<typeof api.telegram.createLink>;
export type TelegramPreferences = FunctionArgs<typeof api.telegram.setPreferences>;

export interface TelegramBackend {
  useTelegramStatus(): TelegramStatus | null | undefined;
  createTelegramLink(): Promise<TelegramLink>;
  unlinkTelegram(): Promise<void>;
  setTelegramPreferences(args: TelegramPreferences): Promise<void>;
}

interface ClientLedgerBackend {
  useBalance(): ClientBalance | undefined;
  useLedgerHistory(): LedgerEntry[] | undefined;
  requestWalletLink(address: string): Promise<WalletLinkChallenge>;
  linkWallet(args: WalletLinkSignature): Promise<WalletLinkResult>;
  checkDeposit(): Promise<DepositCheck>;
  requestWithdrawal(): Promise<void>;
}

interface ClientProductBackend {
  useClientTaskMeta(taskId: string): TaskMeta | undefined;
  useCheckReports(): Record<string, LiveCheckReport> | undefined;
  useMatchingTesters(countryCode: CountryCode, requirements: TaskRequirements): number | undefined;
}

/**
 * One interface, two implementations: real Convex queries, or the in-browser preview
 * used while Firebase/Convex keys are missing. Screens only ever talk to this.
 * The hook members never change for a mounted provider, so calling them is rule-of-hooks safe.
 */
export interface ClientBackend extends Partial<ClientLedgerBackend>, Partial<TelegramBackend>, Partial<ClientProductBackend> {
  mode: "live" | "preview";
  useMe(): Me | null | undefined;
  useTasks(): TaskSummary[] | undefined;
  useTask(taskId: string): TaskDetail | null | undefined;
  usePolicy(): Policy | undefined;
  usePayouts(): Payout[] | undefined;
  createTask(args: CreateTaskArgs): Promise<Id<"tasks">>;
  cancelTask(taskId: Id<"tasks">): Promise<void>;
  reopenTask(taskId: Id<"tasks">): Promise<void>;
  reviewSubmission(args: ReviewArgs): Promise<void>;
  retryPayout(payoutId: Id<"payouts">): Promise<void>;
  cancelPayout(payoutId: Id<"payouts">): Promise<void>;
  updatePolicy(args: UpdatePolicyArgs): Promise<void>;
  updateProfile(args: UpdateProfileArgs): Promise<void>;
  signOut(): Promise<void>;
}

export type ActiveClientBackend = ClientBackend & ClientLedgerBackend & TelegramBackend & ClientProductBackend;

const BackendContext = createContext<ActiveClientBackend | null>(null);

// The server and initial auth frame still use the original loading backend.
const notReady = async () => { throw new Error("Still loading. Try again in a moment."); };
const pendingLedger: ClientLedgerBackend = {
  useBalance: () => undefined,
  useLedgerHistory: () => undefined,
  requestWalletLink: notReady,
  linkWallet: notReady,
  checkDeposit: notReady,
  requestWithdrawal: notReady,
};

const pendingProduct: ClientProductBackend = {
  useClientTaskMeta: () => undefined,
  useCheckReports: () => undefined,
  useMatchingTesters: () => undefined,
};

export const pendingTelegram: TelegramBackend = {
  useTelegramStatus: () => undefined,
  createTelegramLink: notReady,
  unlinkTelegram: notReady,
  setTelegramPreferences: notReady,
};

export function BackendProvider({ value, children }: { value: ClientBackend; children: ReactNode }) {
  const backend = useMemo(() => ({ ...pendingLedger, ...pendingTelegram, ...pendingProduct, ...value }), [value]);
  return <BackendContext.Provider value={backend}>{children}</BackendContext.Provider>;
}

export function useBackend() {
  const backend = useContext(BackendContext);
  if (!backend) throw new Error("useBackend must be used inside the client workspace.");
  return backend;
}
