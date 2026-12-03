export type CountryCode = "BR" | "NG" | "ID" | "CO" | "AR";
export type DeviceOs = "android" | "ios";
export type TaskKind = "payment" | "signup" | "browse" | "other";
export type EstMinutes = 2 | 5 | 10;
export type TesterLevel = "new" | "trusted";

export interface TaskRequirements {
  os?: DeviceOs;
  paymentMethods?: string[];
}

export interface TesterSetup {
  os: DeviceOs;
  deviceModel: string;
  carrier: string;
  paymentMethods: string[];
  languages: string[];
}

export const PAYMENT_METHODS: Record<CountryCode, readonly string[]> = {
  BR: ["Pix", "Nubank", "Mercado Pago"],
  NG: ["OPay", "PalmPay", "Bank transfer"],
  ID: ["GoPay", "OVO", "DANA", "QRIS"],
  CO: ["Nequi", "Daviplata", "PSE"],
  AR: ["Mercado Pago", "MODO"],
};

export const LEVELS: Record<TesterLevel, { label: string; maxRewardUsd: number; maxHolds: number }> = {
  new: { label: "New", maxRewardUsd: 1.5, maxHolds: 1 },
  trusted: { label: "Trusted", maxRewardUsd: 2, maxHolds: 3 },
};

export const TRUSTED_AFTER = 3;
const TRUSTED_APPROVAL_RATE = 0.8;

export function testerLevel(videosApproved: number, approvalRate: number): TesterLevel {
  return videosApproved >= TRUSTED_AFTER && approvalRate >= TRUSTED_APPROVAL_RATE ? "trusted" : "new";
}

export const OS_LABEL: Record<DeviceOs, string> = { android: "Android", ios: "iPhone" };
export const NETWORK_MISMATCH = "Needs a network in its country";
export const NETWORK_UNKNOWN = "We could not confirm your network country.";
export const HOLD_LIMIT = "Finish or release one of your existing claims before starting another.";
export const GUEST_REQUIREMENTS = "Sign in with a tester profile that meets this task’s requirements.";
export const LAST_SEEN_INTERVAL_MS = 60 * 60 * 1000;
export const ACTIVE_TESTER_MS = 14 * 24 * LAST_SEEN_INTERVAL_MS;

export function taskFields(task: { kind?: TaskKind; estMinutes?: EstMinutes; requirements?: TaskRequirements }) {
  return { kind: task.kind ?? "other", estMinutes: task.estMinutes ?? 5, requirements: task.requirements ?? {} };
}

export function supportsPaymentMethods(country: CountryCode | undefined, methods: readonly string[]) {
  return methods.every((method) => country !== undefined && PAYMENT_METHODS[country].includes(method));
}

export function hasRequirements(requirements?: TaskRequirements) {
  return Boolean(requirements?.os || requirements?.paymentMethods?.length);
}

export function requirementMismatch(requirements?: TaskRequirements, profile?: Pick<TesterSetup, "os" | "paymentMethods">) {
  if (requirements?.os && requirements.os !== profile?.os) return `Needs ${OS_LABEL[requirements.os]}`;
  const missing = requirements?.paymentMethods?.find((method) => !profile?.paymentMethods.includes(method));
  return missing ? `Needs ${missing}` : undefined;
}

export function profileMismatch(
  task: { rewardUsdt: number; requirements?: TaskRequirements },
  profile: TesterSetup | undefined,
  level: TesterLevel,
) {
  return requirementMismatch(task.requirements, profile) ??
    (task.rewardUsdt > LEVELS[level].maxRewardUsd ? `Unlocks after ${TRUSTED_AFTER} approved videos` : undefined);
}

export function taskMismatch(
  task: { targetCountryCode: string; rewardUsdt: number; requirements?: TaskRequirements },
  profile: TesterSetup | undefined,
  level: TesterLevel,
  networkCountry?: string | null,
) {
  if (!networkCountry) return NETWORK_UNKNOWN;
  if (task.targetCountryCode !== networkCountry) return NETWORK_MISMATCH;
  return profileMismatch(task, profile, level);
}
