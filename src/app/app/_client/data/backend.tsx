"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useMemo, type ReactNode } from "react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { useAuth } from "@/components/providers/AppProviders";
import type { CountryCode, TaskRequirements } from "@/lib/tester-product";
import {
  BackendProvider,
  type ActiveClientBackend,
  type TelegramBackend,
  type TelegramPreferences,
} from "./backend-core";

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
  const requestWithdrawal = useMutation(api.clientLedger.requestWithdrawal);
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
    requestWithdrawal: async () => { await requestWithdrawal({}); },
    signOut,
  }), [cancel, cancelPayout, checkDeposit, create, linkWallet, reopen, requestWalletLink, requestWithdrawal, retry, review, signOut, telegram, updatePolicy, updateProfile]);

  return <BackendProvider value={backend}>{children}</BackendProvider>;
}
