"use client";

import { ConvexProviderWithAuth, ConvexReactClient, useConvexAuth, useMutation } from "convex/react";
import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import { api } from "../../../convex/_generated/api";
import { convexConfig } from "@/lib/convex-config";
import { getLoadedFirebase, loadFirebase } from "@/lib/firebase-loader";
import { AuthContext, useAuthSession } from "./auth-context";
import { usePreviewMode } from "./PreviewProvider";
import { retryWithBackoff } from "./retry-with-backoff";

const TOKEN_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;
const TOKEN_RECOVERY_DELAYS_MS = [10_000, 20_000, 40_000] as const;

const convex = convexConfig.url ? new ConvexReactClient(convexConfig.url) : null;

function useFirebaseConvexAuth() {
  const { firebaseUser, loading, setError, authEpoch, markTokenRefreshFailed } = useAuthSession();
  const recoveryAttempt = useRef(0);
  const recoveryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionLifetime = useRef<AbortController | null>(null);
  const [recoveryEpoch, setRecoveryEpoch] = useState(0);

  const stopRecovery = useCallback(() => {
    recoveryAttempt.current = 0;
    if (recoveryTimer.current !== null) {
      clearTimeout(recoveryTimer.current);
      recoveryTimer.current = null;
    }
  }, []);

  const scheduleRecovery = useCallback(() => {
    if (!firebaseUser || recoveryTimer.current !== null || recoveryAttempt.current >= TOKEN_RECOVERY_DELAYS_MS.length) return;
    const delay = TOKEN_RECOVERY_DELAYS_MS[recoveryAttempt.current];
    recoveryAttempt.current += 1;
    recoveryTimer.current = setTimeout(() => {
      recoveryTimer.current = null;
      setRecoveryEpoch((epoch) => epoch + 1);
    }, delay);
  }, [firebaseUser]);

  // Establish the lifetime before Convex starts fetching tokens in its effects.
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    sessionLifetime.current = lifetime;
    return () => {
      lifetime.abort();
      stopRecovery();
    };
  }, [stopRecovery]);

  // authEpoch and recoveryEpoch do not change the fetch itself; changing either reinstalls Convex auth.
  const fetchAccessToken = useCallback(async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
    const signal = sessionLifetime.current?.signal;
    if (!firebaseUser || !signal || signal.aborted) return null;
    const isCurrentSession = () => !signal.aborted && getLoadedFirebase()?.auth?.currentUser === firebaseUser;
    try {
      const token = await retryWithBackoff(
        async () => {
          if (!isCurrentSession()) return null;
          const firebase = await loadFirebase();
          return isCurrentSession() ? firebase.getCurrentFirebaseIdToken(firebaseUser, forceRefreshToken) : null;
        },
        isCurrentSession,
        TOKEN_RETRY_DELAYS_MS,
      );
      if (!isCurrentSession()) return null;
      stopRecovery();
      setError(null);
      return token;
    } catch (error) {
      if (isCurrentSession()) {
        markTokenRefreshFailed();
        scheduleRecovery();
        setError(error instanceof Error ? error : new Error("Could not refresh the Firebase session."));
      }
      return null;
    }
  }, [firebaseUser, setError, markTokenRefreshFailed, scheduleRecovery, stopRecovery, authEpoch, recoveryEpoch]);

  return { isLoading: loading, isAuthenticated: !loading && firebaseUser !== null, fetchAccessToken };
}

const convexAuthError = new Error("Convex could not verify this Firebase session.");

function CurrentUserProvider({ children }: { children: ReactNode }) {
  const session = useAuthSession();
  const { firebaseUser } = session;
  const { isLoading, isAuthenticated } = useConvexAuth();
  const ensureCurrentUser = useMutation(api.users.ensureCurrentUser);
  const [profile, setProfile] = useState<{ error: Error | null } | null>(null);
  const pending = useRef<ReturnType<typeof ensureCurrentUser> | null>(null);

  useEffect(() => {
    if (!isAuthenticated || !firebaseUser || getLoadedFirebase()?.auth?.currentUser !== firebaseUser) return;
    let active = true;
    pending.current ??= ensureCurrentUser();
    void pending.current.then(() => {
      if (active && getLoadedFirebase()?.auth?.currentUser === firebaseUser) setProfile({ error: null });
    }).catch((error: unknown) => {
      if (active && getLoadedFirebase()?.auth?.currentUser === firebaseUser) {
        pending.current = null;
        setProfile({ error: error instanceof Error ? error : new Error("Could not initialize your profile.") });
      }
    });
    return () => { active = false; };
  }, [ensureCurrentUser, firebaseUser, isAuthenticated]);

  const loading = session.loading || Boolean(firebaseUser && (isLoading || (isAuthenticated && !profile)));
  const error = session.error ?? (firebaseUser && !isLoading && !isAuthenticated ? convexAuthError : profile?.error ?? null);
  return <AuthContext.Provider value={{ ...session, loading, error }}>{children}</AuthContext.Provider>;
}

function AuthenticatedConvex({ children, deploymentUrl }: { children: ReactNode; deploymentUrl: string }) {
  const [client, setClient] = useState<ConvexReactClient | null>(null);
  useEffect(() => {
    const sessionClient = new ConvexReactClient(deploymentUrl);
    setClient(sessionClient);
    return () => {
      // Let ConvexProviderWithAuth clear authentication before closing its client.
      queueMicrotask(() => { void sessionClient.close(); });
    };
  }, [deploymentUrl]);

  return client && (
    <ConvexProviderWithAuth client={client} useAuth={useFirebaseConvexAuth}>
      <CurrentUserProvider>{children}</CurrentUserProvider>
    </ConvexProviderWithAuth>
  );
}

export function ConvexSession({ children, alwaysLive }: { children: ReactNode; alwaysLive?: boolean }) {
  const { firebaseUser, sessionVersion } = useAuthSession();
  const { preview } = usePreviewMode();
  if (!convex || (preview !== false && !alwaysLive)) return children;
  if (firebaseUser) {
    // Every signed-in session has its own subscriptions and cached query results.
    return <AuthenticatedConvex key={sessionVersion} deploymentUrl={convex.url}>{children}</AuthenticatedConvex>;
  }
  return <ConvexProviderWithAuth client={convex} useAuth={useFirebaseConvexAuth}>{children}</ConvexProviderWithAuth>;
}
