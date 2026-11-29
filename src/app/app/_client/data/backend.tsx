"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { useAuth } from "@/components/providers/AppProviders";

export type Me = NonNullable<FunctionReturnType<typeof api.users.me>>;
export type TaskSummary = FunctionReturnType<typeof api.tasks.listMine>[number];
export type TaskDetail = FunctionReturnType<typeof api.tasks.getMineById>;
export type Submission = TaskDetail["submissions"][number];
export type Policy = FunctionReturnType<typeof api.walletPolicies.getMine>;
export type Payout = FunctionReturnType<typeof api.payouts.listMine>[number];
export type CreateTaskArgs = FunctionArgs<typeof api.tasks.create>;
export type ReviewArgs = FunctionArgs<typeof api.submissions.reviewByOwner>;
export type UpdatePolicyArgs = FunctionArgs<typeof api.walletPolicies.updateMine>;
export type UpdateProfileArgs = FunctionArgs<typeof api.users.updateProfile>;

/**
 * One interface, two implementations: real Convex queries, or the in-browser preview
 * used while Firebase/Convex keys are missing. Screens only ever talk to this.
 * The hook members never change for a mounted provider, so calling them is rule-of-hooks safe.
 */
export interface ClientBackend {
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
  updatePolicy(args: UpdatePolicyArgs): Promise<void>;
  updateProfile(args: UpdateProfileArgs): Promise<void>;
  signOut(): Promise<void>;
}

const BackendContext = createContext<ClientBackend | null>(null);

export function BackendProvider({ value, children }: { value: ClientBackend; children: ReactNode }) {
  return <BackendContext.Provider value={value}>{children}</BackendContext.Provider>;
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
  usePolicy: () => useQuery(api.walletPolicies.getMine),
  usePayouts: () => useQuery(api.payouts.listMine),
};

export function LiveBackendProvider({ children }: { children: ReactNode }) {
  const { signOut } = useAuth();
  const create = useMutation(api.tasks.create);
  const cancel = useMutation(api.tasks.cancel);
  const reopen = useMutation(api.tasks.reopen);
  const review = useMutation(api.submissions.reviewByOwner);
  const retry = useMutation(api.payouts.retry);
  const updatePolicy = useMutation(api.walletPolicies.updateMine);
  const updateProfile = useMutation(api.users.updateProfile);

  const backend = useMemo<ClientBackend>(() => ({
    mode: "live",
    ...liveQueries,
    createTask: (args) => create(args),
    cancelTask: async (taskId) => { await cancel({ taskId }); },
    reopenTask: async (taskId) => { await reopen({ taskId }); },
    reviewSubmission: async (args) => { await review(args); },
    retryPayout: async (payoutId) => { await retry({ payoutId }); },
    updatePolicy: async (args) => { await updatePolicy(args); },
    updateProfile: async (args) => { await updateProfile(args); },
    signOut,
  }), [cancel, create, reopen, retry, review, signOut, updatePolicy, updateProfile]);

  return <BackendProvider value={backend}>{children}</BackendProvider>;
}
