import { v } from "convex/values";

export const countryCodeValidator = v.union(
  v.literal("BR"), v.literal("NG"), v.literal("ID"), v.literal("CO"), v.literal("AR"),
);
export const corridorValidator = v.union(
  v.literal("wBRL"), v.literal("cNGN"), v.literal("IDRX"), v.literal("wCOP"), v.literal("wARS"),
);
export const authProviderValidator = v.union(
  v.literal("google"), v.literal("github"), v.literal("password"),
);
export const roleValidator = v.union(v.literal("client"), v.literal("tester"));
export const payoutModeValidator = v.union(v.literal("auto"), v.literal("manual"));
export const visibilityValidator = v.union(v.literal("public"), v.literal("link_only"));
export const proofRequirementValidator = v.literal("video_required");
export const taskStatusValidator = v.union(
  v.literal("open"), v.literal("claimed"), v.literal("in_review"),
  v.literal("paid"), v.literal("cancelled"), v.literal("expired"),
);
