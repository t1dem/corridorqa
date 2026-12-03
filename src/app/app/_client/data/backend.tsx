"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import type { CountryCode, TaskRequirements } from "@/lib/tester-product";
import type { TaskMeta } from "./product";
import { useAuth } from "@/components/providers/AppProviders";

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
const notReady = async () => { throw new ConvexError("Still loading. Try again in a moment."); };
const pendingLedger: ClientLedgerBackend = {
  useBalance: () => undefined,
  useLedgerHistory: () => undefined,
  requestWalletLink: notReady,
  linkWallet: notReady,
  checkDeposit: notReady,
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

function useTelegramStatus() {
  return useQuery(api.telegram.status);
}

export function useLiveTelegramBackend(): TelegramBackend {
  const createLink = useMutation(api.telegram.createLink);
  const unlink = useMutation(api.telegram.unlink);
  const setPreferences = useMutation(api.telegram.setPreferences);
  return useMemo(() => ({
    useTelegramStatus,
    createTelegramLink: () => createLink({}),
    unlinkTelegram: async () => { await unlink({}); },
    setTelegramPreferences: async (args: TelegramPreferences) => { await setPreferences(args); },
  }), [createLink, unlink, setPreferences]);
}

export function BackendProvider({ value, children }: { value: ClientBackend; children: ReactNode }) {
  const backend = useMemo(() => ({ ...pendingLedger, ...pendingTelegram, ...pendingProduct, ...value }), [value]);
  return <BackendContext.Provider value={backend}>{children}</BackendContext.Provider>;
}

export function useBackend() {
  const backend = useContext(BackendContext);
  if (!backend) throw new Error("useBackend must be used inside the client workspace.");
  return backend;
}

const liveQueries = {
  useMe: () => useQuery(api.users.me),
  useTasks: () => useQuery(api.tasks.listMine, {}),
  // A malformed id in the URL makes Convex throw; the segment's error.tsx catches it.
  useTask: (taskId: string) => useQuery(api.tasks.getMineById, { taskId: taskId as Id<"tasks"> }),
  useClientTaskMeta(taskId: string) {
    const task = useQuery(api.tasks.getMineById, { taskId: taskId as Id<"tasks"> });
    return useMemo(() => task ? { taskId, kind: task.kind, estMinutes: task.estMinutes, requirements: task.requirements } : undefined, [task, taskId]);
  },
  useCheckReports() {
    const reports = useQuery(api.tasks.listCheckReports);
    return useMemo(() => reports && Object.fromEntries(reports.map((report) => [report.submissionId, report])), [reports]);
  },
  useMatchingTesters: (countryCode: CountryCode, requirements: TaskRequirements) =>
    useQuery(api.tasks.countMatchingTesters, { countryCode, requirements }),
  usePolicy: () => useQuery(api.walletPolicies.getMine),
  usePayouts: () => useQuery(api.payouts.listMine),
  useBalance: () => useQuery(api.clientLedger.balance),
  useLedgerHistory: () => useQuery(api.clientLedger.history),
};

export function LiveBackendProvider({ children }: { children: ReactNode }) {
  const { signOut } = useAuth();
  const create = useMutation(api.tasks.create);
  const cancel = useMutation(api.tasks.cancel);
  const reopen = useMutation(api.tasks.reopen);
  const review = useMutation(api.submissions.reviewByOwner);
  const retry = useMutation(api.payouts.retry);
  const cancelPayout = useMutation(api.payouts.cancelFailed);
  const updatePolicy = useMutation(api.walletPolicies.updateMine);
  const updateProfile = useMutation(api.users.updateProfile);
  const requestWalletLink = useMutation(api.walletLinks.requestChallenge);
  const linkWallet = useAction(api.celoDeposits.verifyWalletLink);
  const checkDeposit = useAction(api.celoDeposits.checkMyDeposit);
  const telegram = useLiveTelegramBackend();

  const backend = useMemo<ActiveClientBackend>(() => ({
    mode: "live",
    ...liveQueries,
    ...telegram,
    createTask: (args) => create(args),
    cancelTask: async (taskId) => { await cancel({ taskId }); },
    reopenTask: async (taskId) => { await reopen({ taskId }); },
    reviewSubmission: async (args) => { await review(args); },
    retryPayout: async (payoutId) => { await retry({ payoutId }); },
    cancelPayout: async (payoutId) => { await cancelPayout({ payoutId }); },
    updatePolicy: async (args) => { await updatePolicy(args); },
    updateProfile: async (args) => { await updateProfile(args); },
    requestWalletLink: (address) => requestWalletLink({ address }),
    linkWallet,
    checkDeposit: () => checkDeposit({}),
    signOut,
  }), [cancel, cancelPayout, checkDeposit, create, linkWallet, reopen, requestWalletLink, retry, review, signOut, telegram, updatePolicy, updateProfile]);

  return <BackendProvider value={backend}>{children}</BackendProvider>;
}
