"use client";

import { getApps, initializeApp } from "firebase/app";
import {
  createUserWithEmailAndPassword,
  getAuth,
  GithubAuthProvider,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import { isAddress, zeroAddress } from "viem";

const config = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim(),
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim(),
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim(),
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET?.trim(),
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID?.trim(),
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim(),
};

export const isFirebaseConfigured = Boolean(
  config.apiKey && config.authDomain && config.projectId && config.appId,
);

function initializeFirebaseAuth() {
  if (typeof window === "undefined" || !isFirebaseConfigured) return { auth: null, error: null };
  try {
    const appName = "corridorqa";
    const app = getApps().find((entry) => entry.name === appName) ?? initializeApp(config, appName);
    return { auth: getAuth(app), error: null };
  } catch (error) {
    return {
      auth: null,
      error: error instanceof Error ? error : new Error("Could not initialize Firebase Auth."),
    };
  }
}

const initialized = initializeFirebaseAuth();
export const auth = initialized.auth;
export const firebaseInitializationError = initialized.error;
export const googleProvider = new GoogleAuthProvider();
export const githubProvider = new GithubAuthProvider();
githubProvider.addScope("user:email");

function requireFirebaseAuth() {
  if (!auth) throw firebaseInitializationError ?? new Error("Firebase Auth is unavailable.");
  return auth;
}

export async function signInWithGoogle() {
  return signInWithPopup(requireFirebaseAuth(), googleProvider);
}

export async function signInWithGithub() {
  return signInWithPopup(requireFirebaseAuth(), githubProvider);
}

export async function signInWithEmail(email: string, password: string) {
  return signInWithEmailAndPassword(requireFirebaseAuth(), email.trim(), password);
}

export async function signUpWithEmail(email: string, password: string) {
  return createUserWithEmailAndPassword(requireFirebaseAuth(), email.trim(), password);
}

export async function sendResetEmail(email: string) {
  return sendPasswordResetEmail(requireFirebaseAuth(), email.trim());
}

export async function signOutFirebase() {
  return signOut(requireFirebaseAuth());
}

export async function getCurrentFirebaseIdToken(user: User, forceRefresh: boolean) {
  if (auth?.currentUser !== user) return null;
  const token = await user.getIdToken(forceRefresh);
  return auth?.currentUser === user ? token : null;
}

type BrowserWallet = {
  request(args: { method: "eth_requestAccounts" }): Promise<unknown>;
};

export async function connectBrowserWallet() {
  const wallet = typeof window === "undefined"
    ? undefined
    : (window as Window & { ethereum?: BrowserWallet }).ethereum;
  if (!wallet || typeof wallet.request !== "function") {
    throw new Error("No browser wallet found.");
  }
  const accounts = await wallet.request({ method: "eth_requestAccounts" });
  const account: unknown = Array.isArray(accounts) ? accounts[0] : undefined;
  if (typeof account !== "string" || !isAddress(account, { strict: false }) || account === zeroAddress) {
    throw new Error("The wallet did not return a valid EVM account.");
  }
  return account;
}
