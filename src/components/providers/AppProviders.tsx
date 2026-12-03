"use client";

import { ConvexProviderWithAuth, ConvexReactClient, useConvexAuth, useMutation } from "convex/react";
import { beforeAuthStateChanged, onIdTokenChanged, type User } from "firebase/auth";
import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import { api } from "../../../convex/_generated/api";
import {
  auth,
  firebaseInitializationError,
  getCurrentFirebaseIdToken,
  isFirebaseConfigured,
  sendResetEmail,
  signInWithEmail,
  signInWithGithub,
  signInWithGoogle,
  signOutFirebase,
  signUpWithEmail,
} from "@/lib/firebase";
import { PreviewProvider, usePreviewMode } from "./PreviewProvider";
import { retryWithBackoff } from "./retry-with-backoff";

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
const TOKEN_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;
const TOKEN_RECOVERY_DELAYS_MS = [10_000, 20_000, 40_000] as const;

function initializeConvex() {
  if (!convexUrl) return { client: null, error: null };
  try {
    const url = new URL(convexUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || url.pathname !== "/" || url.hostname.endsWith(".convex.site")) {
      throw new Error("Enter the Convex deployment URL in NEXT_PUBLIC_CONVEX_URL.");
    }
    return { client: new ConvexReactClient(convexUrl), error: null };
  } catch (error) {
    return {
      client: null,
      error: error instanceof Error ? error : new Error("Could not initialize Convex."),
    };
  }
}

const { client: convex, error: convexInitializationError } = initializeConvex();

function useFirebaseSession() {
  const [session, setSession] = useState<{ firebaseUser: User | null; sessionVersion: number; authEpoch: number }>({
    firebaseUser: null, sessionVersion: 0, authEpoch: 0,
  });
  const [loading, setLoading] = useState(isFirebaseConfigured);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const lastUser = useRef<User | null>(null);
  const tokenRefreshFailed = useRef(false);

  useEffect(() => {
    if (!auth) {
      setLoading(false);
      return;
    }
    const updateSession = (user: User | null, tokenEvent = false) => {
      if (lastUser.current !== user) {
        lastUser.current = user;
        tokenRefreshFailed.current = false;
        setSession((current) => ({
          firebaseUser: user, sessionVersion: current.sessionVersion + 1, authEpoch: current.authEpoch,
        }));
        setError(null);
      } else if (tokenEvent && tokenRefreshFailed.current) {
        tokenRefreshFailed.current = false;
        setSession((current) => ({ ...current, authEpoch: current.authEpoch + 1 }));
      }
      setLoading(false);
    };
    const firebaseAuth = auth;
    const unsubscribeBeforeAuthChange = beforeAuthStateChanged(firebaseAuth, (user) => {
      if (firebaseAuth.currentUser !== user) setLoading(true);
    }, () => {
      updateSession(firebaseAuth.currentUser);
    });
    const unsubscribeIdToken = onIdTokenChanged(firebaseAuth, (user) => {
      if (firebaseAuth.currentUser === user) updateSession(user, true);
    }, (error) => {
      updateSession(null);
      setError(error);
    });
    return () => {
      unsubscribeBeforeAuthChange();
      unsubscribeIdToken();
    };
  }, []);

  const markTokenRefreshFailed = useCallback(() => {
    tokenRefreshFailed.current = true;
  }, []);

  const run = useCallback(async <Result,>(operation: () => Promise<Result>) => {
    setError(null);
    try {
      return await operation();
    } catch (error) {
      const failure = error instanceof Error ? error : new Error("Authentication failed.");
      setError(failure);
      throw failure;
    }
  }, []);

  const actions = useMemo(() => ({
    signInWithGoogle: () => run(signInWithGoogle),
    signInWithGithub: () => run(signInWithGithub),
    signInWithEmail: (email: string, password: string) => run(() => signInWithEmail(email, password)),
    signUpWithEmail: (email: string, password: string) => run(() => signUpWithEmail(email, password)),
    sendResetEmail: (email: string) => run(() => sendResetEmail(email)),
    async signOut() {
      setSigningOut(true);
      try {
        await run(signOutFirebase);
      } finally {
        setSigningOut(false);
      }
    },
  }), [run]);

  return {
    ...session,
    loading: loading || signingOut,
    isFirebaseConfigured,
    isConvexConfigured: convex !== null,
    error: error ?? firebaseInitializationError ?? convexInitializationError,
    setError,
    markTokenRefreshFailed,
    ...actions,
  };
}

const AuthContext = createContext<ReturnType<typeof useFirebaseSession> | null>(null);

function AuthProvider({ children }: { children: ReactNode }) {
  const session = useFirebaseSession();
  return <AuthContext.Provider value={session}>{children}</AuthContext.Provider>;
}

function useAuthSession() {
  const session = useContext(AuthContext);
  if (!session) throw new Error("useAuth must be used within AppProviders.");
  return session;
}

export function useAuth() {
  const { setError, sessionVersion, authEpoch, markTokenRefreshFailed, ...session } = useAuthSession();
  return session;
}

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
    const isCurrentSession = () => !signal.aborted && auth?.currentUser === firebaseUser;
    try {
      const token = await retryWithBackoff(
        () => isCurrentSession() ? getCurrentFirebaseIdToken(firebaseUser, forceRefreshToken) : Promise.resolve(null),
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
    if (!isAuthenticated || !firebaseUser || auth?.currentUser !== firebaseUser) return;
    let active = true;
    pending.current ??= ensureCurrentUser();
    void pending.current.then(() => {
      if (active && auth?.currentUser === firebaseUser) setProfile({ error: null });
    }).catch((error: unknown) => {
      if (active && auth?.currentUser === firebaseUser) {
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

function ConvexSession({ children, alwaysLive }: { children: ReactNode; alwaysLive?: boolean }) {
  const { firebaseUser, sessionVersion } = useAuthSession();
  const { preview } = usePreviewMode();
  if (!convex || (preview !== false && !alwaysLive)) return children;
  if (firebaseUser) {
    // Every signed-in session has its own subscriptions and cached query results.
    return <AuthenticatedConvex key={sessionVersion} deploymentUrl={convex.url}>{children}</AuthenticatedConvex>;
  }
  return <ConvexProviderWithAuth client={convex} useAuth={useFirebaseConvexAuth}>{children}</ConvexProviderWithAuth>;
}

/**
 * A live Convex session inside preview mode, for a real /t link opened while the demo is on.
 * Mount it only once the page knows the task is live, so demo use never initializes a live user row.
 */
export function LiveConvexSession({ children }: { children: ReactNode }) {
  return <ConvexSession alwaysLive>{children}</ConvexSession>;
}

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <PreviewProvider>
      <AuthProvider>
        <ConvexSession>{children}</ConvexSession>
      </AuthProvider>
    </PreviewProvider>
  );
}
