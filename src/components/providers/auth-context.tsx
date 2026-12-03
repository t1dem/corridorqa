"use client";

import type { User } from "firebase/auth";
import { createContext, useContext } from "react";

export type AuthSession = {
  firebaseUser: User | null;
  loading: boolean;
  isFirebaseConfigured: boolean;
  isConvexConfigured: boolean;
  error: Error | null;
  signInWithGoogle(): Promise<unknown>;
  signInWithGithub(): Promise<unknown>;
  signInWithEmail(email: string, password: string): Promise<unknown>;
  signUpWithEmail(email: string, password: string): Promise<unknown>;
  sendResetEmail(email: string): Promise<unknown>;
  signOut(): Promise<void>;
};

export type InternalAuthSession = AuthSession & {
  sessionVersion: number;
  authEpoch: number;
  setError(error: Error | null): void;
  markTokenRefreshFailed(): void;
};

export const AuthContext = createContext<InternalAuthSession | null>(null);

export function useAuthSession() {
  const session = useContext(AuthContext);
  if (!session) throw new Error("useAuth must be used within AppProviders.");
  return session;
}

export function useAuth(): AuthSession {
  const { setError, sessionVersion, authEpoch, markTokenRefreshFailed, ...session } = useAuthSession();
  return session;
}
