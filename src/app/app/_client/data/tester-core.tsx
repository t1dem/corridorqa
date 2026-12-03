"use client";

import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import type { CorridorSymbol } from "@/lib/celo-config";
import type { NetworkStatus } from "@/lib/network-telemetry";
import { pendingTelegram, type Me, type TelegramBackend } from "./backend-core";
import type { TaskMatch, TaskMeta, TesterProfile, Earnings } from "./product";

export type { NetworkStatus };
export type CountryCode = NonNullable<Me["countryCode"]>;
export type OpenTask = FunctionReturnType<typeof api.tester.listPublicOpen>[number];
/** getByLinkSecret has the widest shape (a foreign hold shows only its status), so both task views use it. */
export type TesterTask = NonNullable<FunctionReturnType<typeof api.tester.getByLinkSecret>>;
export type MyWork = FunctionReturnType<typeof api.tester.listMyWork>;
export type WorkSubmission = MyWork["submissions"][number];
export type WorkPayout = MyWork["payouts"][number];
/**
 * Guests get a claimAccessToken with their claim; it proves the hold is theirs on every later call.
 * Older deployments don't send one, so it is only passed along when present.
 */
export type ClaimResult = FunctionReturnType<typeof api.claims.claimTask> & { claimAccessToken?: string };
export type ClaimArgs = FunctionArgs<typeof api.claims.claimTask>;
export interface ClaimAccess { claimId: Id<"claims">; claimAccessToken?: string }
type SubmitForClaimArgs = FunctionArgs<typeof api.submissions.submitForClaim>;
export type SubmitResult = FunctionReturnType<typeof api.submissions.submitForClaim>;

/** Everything the tester flow has after /api/tester/verify, plus the file itself for the upload. */
export type VerifiedSubmission = Omit<SubmitForClaimArgs, "videoStorageId"> & {
  claimAccessToken?: string;
  file: File;
  /** Preview only: where the client workspace can play the video back. */
  previewVideoUrl: string;
  /** A retry can reuse the object-storage upload that already finished. */
  videoStorageId?: Id<"_storage">;
  onVideoUploaded?(storageId: Id<"_storage">): void;
  /** Cancelling the send aborts the storage upload and stops the final submit. */
  signal?: AbortSignal;
};

export type UpdateTesterProfileArgs = FunctionArgs<typeof api.tester.updateProfile>;

interface TesterProductBackend {
  useTaskMetas(countryCode?: CountryCode): Record<string, TaskMeta> | undefined;
  useTaskMatches(countryCode?: CountryCode): Record<string, TaskMatch> | undefined;
  useTesterProfile(): TesterProfile | null | undefined;
  useEarnings(fallbackCorridor?: CorridorSymbol): Earnings | null | undefined;
  updateTesterProfile(args: UpdateTesterProfileArgs): Promise<void>;
}

export interface TesterBackend extends Partial<TelegramBackend>, Partial<TesterProductBackend> {
  mode: "live" | "preview";
  useMe(): Me | null | undefined;
  useNetwork(): NetworkStatus | undefined;
  useOpenTasks(filterCountryCode?: CountryCode, networkCountryCode?: CountryCode | null): OpenTask[] | undefined;
  useTaskById(taskId: string, submissionId?: string): TesterTask | null | undefined;
  useTaskByLink(linkSecret: string, access?: ClaimAccess): TesterTask | null | undefined;
  useMyWork(): MyWork | undefined;
  claimTask(args: ClaimArgs): Promise<ClaimResult>;
  releaseClaim(args: ClaimAccess & { linkSecret?: string }): Promise<void>;
  submitVerified(args: VerifiedSubmission): Promise<SubmitResult>;
}

export type ActiveTesterBackend = TesterBackend & TelegramBackend & TesterProductBackend;

const pendingProduct: TesterProductBackend = {
  useTaskMetas: () => undefined,
  useTaskMatches: () => undefined,
  useTesterProfile: () => undefined,
  useEarnings: () => undefined,
  updateTesterProfile: async () => { throw new Error("Still loading. Try again in a moment."); },
};

const TesterContext = createContext<ActiveTesterBackend | null>(null);

export function TesterBackendProvider({ value, children }: { value: TesterBackend; children: ReactNode }) {
  const backend = useMemo(() => ({ ...pendingTelegram, ...pendingProduct, ...value }), [value]);
  return <TesterContext.Provider value={backend}>{children}</TesterContext.Provider>;
}

export function useTesterBackend() {
  const backend = useContext(TesterContext);
  if (!backend) throw new Error("useTesterBackend must be used inside a tester provider.");
  return backend;
}

export function tokenArg(claimAccessToken?: string) {
  return claimAccessToken ? { claimAccessToken } : {};
}
