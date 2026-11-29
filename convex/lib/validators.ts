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

export const deviceOsValidator = v.union(v.literal("android"), v.literal("ios"));
export const taskKindValidator = v.union(v.literal("payment"), v.literal("signup"), v.literal("browse"), v.literal("other"));
export const estMinutesValidator = v.union(v.literal(2), v.literal(5), v.literal(10));
export const taskRequirementsValidator = v.object({
  os: v.optional(deviceOsValidator),
  paymentMethods: v.optional(v.array(v.string())),
});
export const testerSetupFields = {
  os: deviceOsValidator,
  deviceModel: v.string(),
  carrier: v.string(),
  paymentMethods: v.array(v.string()),
  languages: v.array(v.string()),
};
export const stepResultValidator = v.object({
  step: v.number(),
  passed: v.union(v.boolean(), v.null()),
  atSec: v.optional(v.number()),
  note: v.optional(v.string()),
});
export const recordingFactsValidator = v.object({
  city: v.optional(v.string()),
  device: v.optional(v.string()),
  timeZone: v.optional(v.string()),
});
