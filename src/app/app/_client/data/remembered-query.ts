"use client";

import { useQuery } from "convex/react";
import { getFunctionName, type FunctionReference, type OptionalRestArgs } from "convex/server";
import { useAuth } from "@/components/providers/AppProviders";

// Convex drops a query's result when the last component using it unmounts, so every visit to a screen
// started from undefined and showed skeletons. Keeping the last result for the tab lets a return visit
// paint at once while the live subscription catches up. Keyed by the signed-in user so an account
// switch never shows the previous account's data.
const remembered = new Map<string, unknown>();

export function useRememberedQuery<Query extends FunctionReference<"query">>(
  query: Query,
  ...args: OptionalRestArgs<Query>
): Query["_returnType"] | undefined {
  const uid = useAuth().firebaseUser?.uid ?? "";
  const live = useQuery(query, ...args);
  const key = `${uid}:${getFunctionName(query)}:${JSON.stringify(args[0] ?? {})}`;
  if (live !== undefined) remembered.set(key, live);
  return live ?? (remembered.get(key) as Query["_returnType"] | undefined);
}
