import type { UserIdentity } from "convex/server";
import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { firebaseIssuer, getFirebaseProjectId } from "./firebase";

type DatabaseCtx = QueryCtx | MutationCtx;

export async function getCurrentIdentity(ctx: Pick<QueryCtx, "auth">) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  const projectId = getFirebaseProjectId();
  if (!projectId) {
    throw new ConvexError("FIREBASE_PROJECT_ID is missing from the Convex deployment.");
  }
  if (identity.issuer !== firebaseIssuer(projectId)) {
    throw new ConvexError("The Firebase token issuer does not match the configured project.");
  }
  return identity;
}

export function findUser(ctx: DatabaseCtx, tokenIdentifier: string) {
  return ctx.db
    .query("users")
    .withIndex("by_tokenIdentifier", (q) => q.eq("tokenIdentifier", tokenIdentifier))
    .unique();
}

export async function getCurrentUser(ctx: DatabaseCtx) {
  const identity = await getCurrentIdentity(ctx);
  return identity ? findUser(ctx, identity.tokenIdentifier) : null;
}

export async function requireUser(ctx: DatabaseCtx) {
  const user = await getCurrentUser(ctx);
  if (!user) throw new ConvexError("Sign in and initialize your profile first.");
  return user;
}

export async function requireOwnedTask(ctx: DatabaseCtx, taskId: Id<"tasks">, ownerId: Id<"users">) {
  const task = await ctx.db.get("tasks", taskId);
  if (!task || task.ownerId !== ownerId) throw new ConvexError("Task not found.");
  return task;
}

function readFirebaseProviderClaim(claims: unknown) {
  if (typeof claims === "string") {
    try {
      claims = JSON.parse(claims);
    } catch {
      return undefined;
    }
  }
  if (claims && typeof claims === "object" && !Array.isArray(claims) && "sign_in_provider" in claims) {
    return claims.sign_in_provider;
  }
}

export function getFirebaseProvider(identity: UserIdentity) {
  const provider = identity["firebase.sign_in_provider"] ?? readFirebaseProviderClaim(identity.firebase);
  switch (provider) {
    case "google.com": return "google";
    case "github.com": return "github";
    case "password": return "password";
    default: throw new ConvexError("This Firebase sign-in provider is unsupported.");
  }
}

export function validateEvmAddress(value: string) {
  const address = value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(address) || /^0x0{40}$/.test(address)) {
    throw new ConvexError("Enter a non-zero EVM address.");
  }
  return address;
}

export function validateHttpsUrl(value: string) {
  const input = value.trim();
  if (!/^https:\/\//i.test(input)) throw new ConvexError("Enter a valid HTTPS URL.");
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ConvexError("Enter a valid HTTPS URL.");
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    throw new ConvexError("Enter a valid HTTPS URL.");
  }
  return url.href;
}

export function generateLinkSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashAccessToken(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function generateClaimNonce() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const code = Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
  return `CQ-${code.slice(0, 4)}-${code.slice(4)}`;
}
