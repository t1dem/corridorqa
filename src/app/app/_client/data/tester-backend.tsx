"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { NetworkStatus } from "@/lib/network-telemetry";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { pendingTelegram, useLiveTelegramBackend, type Me, type TelegramBackend } from "./backend";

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
};

export interface TesterBackend extends Partial<TelegramBackend> {
  mode: "live" | "preview";
  useMe(): Me | null | undefined;
  useNetwork(): NetworkStatus | undefined;
  useOpenTasks(countryCode?: CountryCode): OpenTask[] | undefined;
  useTaskById(taskId: string): TesterTask | null | undefined;
  useTaskByLink(linkSecret: string, access?: ClaimAccess): TesterTask | null | undefined;
  useMyWork(): MyWork | undefined;
  claimTask(args: ClaimArgs): Promise<ClaimResult>;
  releaseClaim(args: ClaimAccess & { linkSecret?: string }): Promise<void>;
  submitVerified(args: VerifiedSubmission): Promise<SubmitResult>;
}

export type ActiveTesterBackend = TesterBackend & TelegramBackend;

const TesterContext = createContext<ActiveTesterBackend | null>(null);

export function TesterBackendProvider({ value, children }: { value: TesterBackend; children: ReactNode }) {
  const backend = useMemo(() => ({ ...pendingTelegram, ...value }), [value]);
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

function useNetwork() {
  const [network, setNetwork] = useState<NetworkStatus>();

  useEffect(() => {
    const controller = new AbortController();

    async function loadNetwork() {
      try {
        const response = await fetch("/api/tester/network", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Network check failed.");
        const result: NetworkStatus = await response.json();
        if (!controller.signal.aborted) setNetwork(result);
      } catch {
        if (!controller.signal.aborted) {
          setNetwork({ status: "unknown", countryCode: null, observedCountry: null });
        }
      }
    }

    void loadNetwork();
    return () => controller.abort();
  }, []);

  return network;
}

const liveQueries = {
  useMe: () => useQuery(api.users.me),
  useNetwork,
  useOpenTasks: (countryCode?: CountryCode) => useQuery(api.tester.listPublicOpen, { countryCode }),
  // A malformed id in the URL makes Convex throw; the segment's error.tsx catches it.
  useTaskById: (taskId: string) => useQuery(api.tester.getPublicTaskById, { taskId: taskId as Id<"tasks"> }),
  useTaskByLink: (linkSecret: string, access?: ClaimAccess) =>
    useQuery(api.tester.getByLinkSecret, { linkSecret, claimId: access?.claimId, ...tokenArg(access?.claimAccessToken) }),
  useMyWork: () => useQuery(api.tester.listMyWork),
};

/** Works signed out too: /t/[linkSecret] lets a guest claim and submit with the link alone. */
export function LiveTesterProvider({ children }: { children: ReactNode }) {
  const claim = useMutation(api.claims.claimTask);
  const release = useMutation(api.claims.releaseClaim);
  const uploadUrl = useMutation(api.submissions.generateUploadUrlForClaim);
  const submit = useMutation(api.submissions.submitForClaim);

  const telegram = useLiveTelegramBackend();
  const backend = useMemo<ActiveTesterBackend>(() => ({
    mode: "live",
    ...liveQueries,
    ...telegram,
    claimTask: (args) => claim(args),
    releaseClaim: async ({ claimAccessToken, ...args }) => { await release({ ...args, ...tokenArg(claimAccessToken) }); },
    async submitVerified({ file, previewVideoUrl: _previewOnly, claimAccessToken, ...args }) {
      const url = await uploadUrl({ claimId: args.claimId, linkSecret: args.linkSecret, ...tokenArg(claimAccessToken) });
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": file.type }, body: file });
      if (!response.ok) throw new Error("The video upload failed. Try again.");
      const { storageId } = await response.json() as { storageId: Id<"_storage"> };
      return submit({ ...args, videoStorageId: storageId, ...tokenArg(claimAccessToken) });
    },
  }), [claim, release, submit, telegram, uploadUrl]);

  return <TesterBackendProvider value={backend}>{children}</TesterBackendProvider>;
}
