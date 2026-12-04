/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as celoDeposits from "../celoDeposits.js";
import type * as claims from "../claims.js";
import type * as clientLedger from "../clientLedger.js";
import type * as crons from "../crons.js";
import type * as http from "../http.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_claims from "../lib/claims.js";
import type * as lib_deposits from "../lib/deposits.js";
import type * as lib_evidenceLimits from "../lib/evidenceLimits.js";
import type * as lib_firebase from "../lib/firebase.js";
import type * as lib_ledger from "../lib/ledger.js";
import type * as lib_policy from "../lib/policy.js";
import type * as lib_telegram from "../lib/telegram.js";
import type * as lib_testerStats from "../lib/testerStats.js";
import type * as lib_validators from "../lib/validators.js";
import type * as payoutSettlement from "../payoutSettlement.js";
import type * as payoutWatch from "../payoutWatch.js";
import type * as payoutWatchState from "../payoutWatchState.js";
import type * as payouts from "../payouts.js";
import type * as submissions from "../submissions.js";
import type * as tasks from "../tasks.js";
import type * as telegram from "../telegram.js";
import type * as telegramSender from "../telegramSender.js";
import type * as tester from "../tester.js";
import type * as users from "../users.js";
import type * as walletLinks from "../walletLinks.js";
import type * as walletPolicies from "../walletPolicies.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  celoDeposits: typeof celoDeposits;
  claims: typeof claims;
  clientLedger: typeof clientLedger;
  crons: typeof crons;
  http: typeof http;
  "lib/auth": typeof lib_auth;
  "lib/claims": typeof lib_claims;
  "lib/deposits": typeof lib_deposits;
  "lib/evidenceLimits": typeof lib_evidenceLimits;
  "lib/firebase": typeof lib_firebase;
  "lib/ledger": typeof lib_ledger;
  "lib/policy": typeof lib_policy;
  "lib/telegram": typeof lib_telegram;
  "lib/testerStats": typeof lib_testerStats;
  "lib/validators": typeof lib_validators;
  payoutSettlement: typeof payoutSettlement;
  payoutWatch: typeof payoutWatch;
  payoutWatchState: typeof payoutWatchState;
  payouts: typeof payouts;
  submissions: typeof submissions;
  tasks: typeof tasks;
  telegram: typeof telegram;
  telegramSender: typeof telegramSender;
  tester: typeof tester;
  users: typeof users;
  walletLinks: typeof walletLinks;
  walletPolicies: typeof walletPolicies;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
