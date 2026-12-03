"use client";

import { useConvexAuth, useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ConvexError } from "convex/values";
import { useAuth } from "@/components/providers/AppProviders";
import type { CorridorSymbol } from "@/lib/celo-config";
import { LAST_SEEN_INTERVAL_MS } from "@/lib/tester-product";
import type { TaskMatch, TaskMeta, TesterProfile, Earnings } from "./product";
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
  updateTesterProfile: async () => { throw new ConvexError("Still loading. Try again in a moment."); },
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

const NETWORK_CHECK_TIMEOUT_MS = 10_000;

function useNetwork() {
  const [network, setNetwork] = useState<NetworkStatus>();
  const [check, setCheck] = useState(0);

  // A tester who turns off a VPN or switches to mobile data comes back to the tab: check again then.
  useEffect(() => {
    const recheck = () => { if (document.visibilityState === "visible") setCheck((count) => count + 1); };
    window.addEventListener("online", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("online", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), NETWORK_CHECK_TIMEOUT_MS);
    let unmounted = false;

    async function loadNetwork() {
      try {
        const response = await fetch("/api/tester/network", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Network check failed.");
        const result: NetworkStatus = await response.json();
        if (!unmounted) setNetwork(result);
      } catch {
        // A hung or failed check resolves to "unknown" so the task screen never waits on it forever.
        if (!unmounted) setNetwork({ status: "unknown", countryCode: null, observedCountry: null });
      } finally {
        clearTimeout(timeout);
      }
    }

    void loadNetwork();
    return () => {
      unmounted = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [check]);

  return network;
}

function openTasksArgs(filterCountryCode?: CountryCode, networkCountryCode?: CountryCode | null) {
  const countryCode = networkCountryCode ?? undefined;
  return filterCountryCode === countryCode ? { countryCode } : { countryCode, filterCountryCode };
}

const liveQueries = {
  useMe: () => useQuery(api.users.me),
  useNetwork,
  useOpenTasks: (filterCountryCode?: CountryCode, networkCountryCode?: CountryCode | null) =>
    useQuery(api.tester.listPublicOpen, openTasksArgs(filterCountryCode, networkCountryCode)),
  useTaskMetas(filterCountryCode?: CountryCode) {
    const tasks = useQuery(api.tester.listPublicOpen, openTasksArgs(filterCountryCode, filterCountryCode));
    return useMemo(() => tasks && Object.fromEntries(tasks.map(({ _id: taskId, kind, estMinutes, requirements }) =>
      [taskId, { taskId, kind, estMinutes, requirements }],
    )), [tasks]);
  },
  useTaskMatches(countryCode?: CountryCode) {
    const tasks = useQuery(api.tester.listPublicOpen, { countryCode });
    return useMemo(() => tasks && Object.fromEntries(tasks.map(({ _id: taskId, forYou, reason }) =>
      [taskId, { taskId, forYou, reason }],
    )), [tasks]);
  },
  useTesterProfile: () => useQuery(api.tester.getProfile),
  useEarnings: (fallbackCorridor?: CorridorSymbol) => useQuery(api.tester.getEarnings, { fallbackCorridor }),
  // A malformed id in the URL makes Convex throw; the segment's error.tsx catches it.
  useTaskById: (taskId: string, submissionId?: string) => useQuery(api.tester.getPublicTaskById, {
    taskId: taskId as Id<"tasks">, submissionId: submissionId as Id<"submissions"> | undefined,
  }),
  useTaskByLink: (linkSecret: string, access?: ClaimAccess) =>
    useQuery(api.tester.getByLinkSecret, { linkSecret, claimId: access?.claimId, ...tokenArg(access?.claimAccessToken) }),
  useMyWork: () => useQuery(api.tester.listMyWork),
};

/** Works signed out too: /t/[linkSecret] lets a guest claim and submit with the link alone. */
export function LiveTesterProvider({ children }: { children: ReactNode }) {
  const { firebaseUser } = useAuth();
  const { isAuthenticated } = useConvexAuth();
  const me = useQuery(api.users.me, isAuthenticated ? {} : "skip");
  const touchTester = useMutation(api.users.touchTester);
  const updateTesterProfile = useMutation(api.tester.updateProfile);
  const claim = useMutation(api.claims.claimTask);
  const release = useMutation(api.claims.releaseClaim);
  const uploadUrl = useMutation(api.submissions.generateUploadUrlForClaim);
  const submit = useMutation(api.submissions.submitForClaim);

  const telegram = useLiveTelegramBackend();

  const hasTesterProfile = Boolean(me?.testerProfile);
  const userId = me?._id;
  useEffect(() => {
    if (!hasTesterProfile || !userId) return;
    let lastAttempt = 0;
    function touchIfVisible() {
      const now = Date.now();
      if (document.visibilityState !== "visible" || now - lastAttempt < LAST_SEEN_INTERVAL_MS) return;
      lastAttempt = now;
      void touchTester({}).catch(() => {});
    }
    touchIfVisible();
    const timer = window.setInterval(touchIfVisible, LAST_SEEN_INTERVAL_MS);
    document.addEventListener("visibilitychange", touchIfVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", touchIfVisible);
    };
  }, [hasTesterProfile, touchTester, userId]);

  const backend = useMemo<ActiveTesterBackend>(() => ({
    mode: "live",
    ...liveQueries,
    ...telegram,
    async claimTask(args) {
      if (!firebaseUser) return claim(args);
      const token = await firebaseUser.getIdToken();
      const response = await fetch("/api/tester/network?claim=1", {
        cache: "no-store",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new ConvexError("Check your network before claiming this task.");
      const { networkToken } = await response.json() as { networkToken?: string };
      if (!networkToken) throw new ConvexError("Check your network before claiming this task.");
      return claim({ ...args, networkToken });
    },
    updateTesterProfile: async (args) => { await updateTesterProfile(args); },
    releaseClaim: async ({ claimAccessToken, ...args }) => { await release({ ...args, ...tokenArg(claimAccessToken) }); },
    async submitVerified({ file, previewVideoUrl: _previewOnly, claimAccessToken, videoStorageId, onVideoUploaded, signal, ...args }) {
      let storageId = videoStorageId;
      if (!storageId) {
        const url = await uploadUrl({ claimId: args.claimId, linkSecret: args.linkSecret, ...tokenArg(claimAccessToken) });
        const response = await fetch(url, { method: "POST", headers: { "Content-Type": file.type }, body: file, signal });
        if (!response.ok) throw new Error("The video upload failed. Try again.");
        storageId = (await response.json() as { storageId: Id<"_storage"> }).storageId;
        onVideoUploaded?.(storageId);
      }
      // The mutation itself cannot be cancelled once sent, so a cancelled send stops here.
      if (signal?.aborted) throw signal.reason;
      return submit({ ...args, videoStorageId: storageId, ...tokenArg(claimAccessToken) });
    },
  }), [claim, firebaseUser, release, submit, telegram, updateTesterProfile, uploadUrl]);

  return <TesterBackendProvider value={backend}>{children}</TesterBackendProvider>;
}
