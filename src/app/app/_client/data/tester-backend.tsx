"use client";

import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { useAuth } from "@/components/providers/AppProviders";
import type { CorridorSymbol } from "@/lib/celo-config";
import type { NetworkStatus } from "@/lib/network-telemetry";
import { LAST_SEEN_INTERVAL_MS } from "@/lib/tester-product";
import { useLiveTelegramBackend } from "./backend";
import { useRememberedQuery } from "./remembered-query";
import {
  TesterBackendProvider,
  tokenArg,
  type ActiveTesterBackend,
  type ClaimAccess,
  type CountryCode,
} from "./tester-core";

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
  useMe: () => useRememberedQuery(api.users.me),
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
  useEarnings: (fallbackCorridor?: CorridorSymbol) => useRememberedQuery(api.tester.getEarnings, { fallbackCorridor }),
  // A malformed id in the URL makes Convex throw; the segment's error.tsx catches it.
  useTaskById: (taskId: string, submissionId?: string) => useQuery(api.tester.getPublicTaskById, {
    taskId: taskId as Id<"tasks">, submissionId: submissionId as Id<"submissions"> | undefined,
  }),
  useTaskByLink: (linkSecret: string, access?: ClaimAccess) =>
    useQuery(api.tester.getByLinkSecret, { linkSecret, claimId: access?.claimId, ...tokenArg(access?.claimAccessToken) }),
  useMyWork: () => useRememberedQuery(api.tester.listMyWork),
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
