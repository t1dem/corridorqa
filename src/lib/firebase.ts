"use client";

import { getApps, initializeApp } from "firebase/app";
import {
  beforeAuthStateChanged,
  createUserWithEmailAndPassword,
  getAuth,
  GithubAuthProvider,
  GoogleAuthProvider,
  onIdTokenChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import { firebaseConfig, isFirebaseConfigured } from "./firebase-config";

export { beforeAuthStateChanged, isFirebaseConfigured, onIdTokenChanged };

function initializeFirebaseAuth() {
  if (typeof window === "undefined" || !isFirebaseConfigured) return { auth: null, error: null };
  try {
    const appName = "corridorqa";
    const app = getApps().find((entry) => entry.name === appName) ?? initializeApp(firebaseConfig, appName);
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
