"use client";

import { ConvexProviderWithAuth, ConvexReactClient, useConvexAuth, useMutation } from "convex/react";
import { beforeAuthStateChanged, onIdTokenChanged, type User } from "firebase/auth";
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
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

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();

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
  const [session, setSession] = useState<{ firebaseUser: User | null; sessionVersion: number }>({
    firebaseUser: null, sessionVersion: 0,
  });
  const [loading, setLoading] = useState(isFirebaseConfigured);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const lastUser = useRef<User | null>(null);

  useEffect(() => {
    if (!auth) {
      setLoading(false);
      return;
    }
    const updateSession = (user: User | null) => {
      if (lastUser.current !== user) {
        lastUser.current = user;
        setSession((current) => ({ firebaseUser: user, sessionVersion: current.sessionVersion + 1 }));
        setError(null);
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
      if (firebaseAuth.currentUser === user) updateSession(user);
    }, (error) => {
      updateSession(null);
      setError(error);
    });
    return () => {
      unsubscribeBeforeAuthChange();
      unsubscribeIdToken();
    };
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
  const { setError, sessionVersion, ...session } = useAuthSession();
  return session;
}

function useFirebaseConvexAuth() {
  const { firebaseUser, loading, setError } = useAuthSession();

  const fetchAccessToken = useCallback(async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
    if (!firebaseUser) return null;
    try {
      return await getCurrentFirebaseIdToken(firebaseUser, forceRefreshToken);
    } catch (error) {
      if (auth?.currentUser === firebaseUser) {
        setError(error instanceof Error ? error : new Error("Could not refresh the Firebase session."));
      }
      return null;
    }
  }, [firebaseUser, setError]);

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

function ConvexSession({ children }: { children: ReactNode }) {
  const { firebaseUser, sessionVersion } = useAuthSession();
  const { preview } = usePreviewMode();
  if (!convex || preview !== false) return children;
  if (firebaseUser) {
    // Every signed-in session has its own subscriptions and cached query results.
    return <AuthenticatedConvex key={sessionVersion} deploymentUrl={convex.url}>{children}</AuthenticatedConvex>;
  }
  return <ConvexProviderWithAuth client={convex} useAuth={useFirebaseConvexAuth}>{children}</ConvexProviderWithAuth>;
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
