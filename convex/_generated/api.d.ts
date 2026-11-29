/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as claims from "../claims.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_claims from "../lib/claims.js";
import type * as lib_evidenceLimits from "../lib/evidenceLimits.js";
import type * as lib_firebase from "../lib/firebase.js";
import type * as lib_policy from "../lib/policy.js";
import type * as lib_validators from "../lib/validators.js";
import type * as payoutSettlement from "../payoutSettlement.js";
import type * as payouts from "../payouts.js";
import type * as submissions from "../submissions.js";
import type * as tasks from "../tasks.js";
import type * as tester from "../tester.js";
import type * as users from "../users.js";
import type * as walletPolicies from "../walletPolicies.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  claims: typeof claims;
  "lib/auth": typeof lib_auth;
  "lib/claims": typeof lib_claims;
  "lib/evidenceLimits": typeof lib_evidenceLimits;
  "lib/firebase": typeof lib_firebase;
  "lib/policy": typeof lib_policy;
  "lib/validators": typeof lib_validators;
  payoutSettlement: typeof payoutSettlement;
  payouts: typeof payouts;
  submissions: typeof submissions;
  tasks: typeof tasks;
  tester: typeof tester;
  users: typeof users;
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
