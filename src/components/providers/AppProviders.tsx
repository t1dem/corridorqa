"use client";

import {
  useCallback, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import { convexConfig } from "@/lib/convex-config";
import { isFirebaseConfigured } from "@/lib/firebase-config";
import { getLoadedFirebase, loadFirebase } from "@/lib/firebase-loader";
import { AuthContext, useAuth } from "./auth-context";
import { PreviewProvider } from "./PreviewProvider";
import { saveSignedInHint } from "./signed-in-hint";

export { useAuth };

// Start the auth chunk while the shell hydrates; the session listener still awaits the same promise.
if (typeof window !== "undefined" && isFirebaseConfigured) void loadFirebase().catch(() => undefined);

function useFirebaseSession() {
  const [session, setSession] = useState<{
    firebaseUser: import("firebase/auth").User | null;
    sessionVersion: number;
    authEpoch: number;
  }>({ firebaseUser: null, sessionVersion: 0, authEpoch: 0 });
  const [loading, setLoading] = useState(isFirebaseConfigured);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [initializationError, setInitializationError] = useState<Error | null>(null);
  const lastUser = useRef<import("firebase/auth").User | null>(null);
  const tokenRefreshFailed = useRef(false);

  useEffect(() => {
    if (!isFirebaseConfigured) {
      setLoading(false);
      return;
    }
    let active = true;
    let unsubscribeBeforeAuthChange: (() => void) | undefined;
    let unsubscribeIdToken: (() => void) | undefined;

    void loadFirebase().then((firebase) => {
      if (!active) return;
      setInitializationError(firebase.firebaseInitializationError);
      const firebaseAuth = firebase.auth;
      if (!firebaseAuth) {
        setLoading(false);
        return;
      }

      const updateSession = (user: import("firebase/auth").User | null, tokenEvent = false) => {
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

      unsubscribeBeforeAuthChange = firebase.beforeAuthStateChanged(firebaseAuth, (user) => {
        if (firebaseAuth.currentUser !== user) setLoading(true);
      }, () => {
        updateSession(firebaseAuth.currentUser);
      });
      unsubscribeIdToken = firebase.onIdTokenChanged(firebaseAuth, (user) => {
        if (firebaseAuth.currentUser === user) updateSession(user, true);
      }, (error) => {
        updateSession(null);
        setError(error);
      });
    }).catch((error: unknown) => {
      if (!active) return;
      setLoading(false);
      setError(error instanceof Error ? error : new Error("Could not load Firebase Auth."));
    });

    return () => {
      active = false;
      unsubscribeBeforeAuthChange?.();
      unsubscribeIdToken?.();
    };
  }, []);

  // Remembered for the next visit, so the shell can show sign-in at once instead of the workspace skeleton.
  useEffect(() => {
    if (!loading && !signingOut) saveSignedInHint(session.firebaseUser !== null);
  }, [loading, signingOut, session.firebaseUser]);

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
    // Safari only lets a tap open a popup if signInWithPopup runs in the same task, so skip the await once loaded.
    signInWithGoogle: () => run(() => getLoadedFirebase()?.signInWithGoogle() ?? loadFirebase().then((f) => f.signInWithGoogle())),
    signInWithGithub: () => run(() => getLoadedFirebase()?.signInWithGithub() ?? loadFirebase().then((f) => f.signInWithGithub())),
    signInWithEmail: (email: string, password: string) => run(async () => (await loadFirebase()).signInWithEmail(email, password)),
    signUpWithEmail: (email: string, password: string) => run(async () => (await loadFirebase()).signUpWithEmail(email, password)),
    sendResetEmail: (email: string) => run(async () => (await loadFirebase()).sendResetEmail(email)),
    async signOut() {
      setSigningOut(true);
      try {
        await run(async () => (await loadFirebase()).signOutFirebase());
      } finally {
        setSigningOut(false);
      }
    },
  }), [run]);

  return {
    ...session,
    loading: loading || signingOut,
    isFirebaseConfigured,
    isConvexConfigured: convexConfig.url !== null,
    error: error ?? initializationError ?? convexConfig.error,
    setError,
    markTokenRefreshFailed,
    ...actions,
  };
}

function AuthProvider({ children }: { children: ReactNode }) {
  const session = useFirebaseSession();
  return <AuthContext.Provider value={session}>{children}</AuthContext.Provider>;
}

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <PreviewProvider>
      <AuthProvider>{children}</AuthProvider>
    </PreviewProvider>
  );
}
