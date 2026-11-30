"use client";

import { ConvexError } from "convex/values";
import { createContext, useContext, type ReactNode } from "react";
import { BackendProvider, type ClientBackend } from "./backend";
import { TesterBackendProvider, type NetworkStatus, type TesterBackend } from "./tester-backend";

/*
 * Before the shell knows whether this is the preview or a signed-in account (the server render, and the
 * first client frame before localStorage and auth are read), screens get a backend whose queries are all
 * still loading. They render their skeletons, so the page is laid out from the first byte.
 */

const notReady = async (): Promise<never> => { throw new ConvexError("Still loading. Try again in a moment."); };
const loading = () => undefined;

const pendingClient: ClientBackend = {
  mode: "live",
  useMe: loading,
  useTasks: loading,
  useTask: loading,
  usePolicy: loading,
  usePayouts: loading,
  createTask: notReady,
  cancelTask: notReady,
  reopenTask: notReady,
  reviewSubmission: notReady,
  retryPayout: notReady,
  cancelPayout: notReady,
  updatePolicy: notReady,
  updateProfile: notReady,
  signOut: notReady,
};

const pendingTester: TesterBackend = {
  mode: "live",
  useMe: loading,
  useNetwork: loading,
  useOpenTasks: loading,
  useTaskById: loading,
  useTaskByLink: loading,
  useMyWork: loading,
  claimTask: notReady,
  releaseClaim: notReady,
  submitVerified: notReady,
};

export function PendingProvider({ children }: { children: ReactNode }) {
  return (
    <BackendProvider value={pendingClient}>
      <TesterBackendProvider value={pendingTester}>{children}</TesterBackendProvider>
    </BackendProvider>
  );
}

/*
 * The tester's network check is a fetch. The shell runs it once and keeps the answer, so the feed and a task
 * page don't each wait for their own request when the tester moves between them.
 */
const NetworkContext = createContext<NetworkStatus | undefined>(undefined);

export function NetworkProvider({ value, children }: { value: NetworkStatus | undefined; children: ReactNode }) {
  return <NetworkContext.Provider value={value}>{children}</NetworkContext.Provider>;
}

export function useShellNetwork() {
  return useContext(NetworkContext);
}
