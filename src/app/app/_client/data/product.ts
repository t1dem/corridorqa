"use client";

/*
 * Product data the Convex backend doesn't serve yet (APP-SPEC section 2, the parts marked NEW).
 * Each type is a shape one table or one indexed query can return; the hooks give demo values in the preview
 * and `undefined` in live mode until the backend implements them. Screens hide the block when it's undefined,
 * they never show a placeholder.
 */

import { useMemo } from "react";
import type { CorridorSymbol } from "@/lib/celo-config";
import { useBackend } from "./backend";
import { useTesterBackend } from "./tester-backend";
import { PREVIEW_PRODUCT } from "./preview/product-seed";

export type CountryCode = "BR" | "NG" | "ID" | "CO" | "AR";
export type TaskKind = "payment" | "signup" | "browse" | "other";
export type EstMinutes = 2 | 5 | 10;
export type DeviceOs = "android" | "ios";
export type TesterLevel = "new" | "trusted";

/** Stored on the task. Empty requirements mean anyone in the country can take it. */
export interface TaskRequirements {
  os?: DeviceOs;
  paymentMethods?: string[];
}

/** New task fields: tasks.kind, tasks.estMinutes, tasks.requirements. */
export interface TaskMeta {
  taskId: string;
  kind: TaskKind;
  estMinutes: EstMinutes;
  requirements: TaskRequirements;
}

/** One checklist line judged by the agent. `step` is the 0-based index into the task's checklist. */
export interface StepResult {
  step: number;
  /** null = the agent couldn't tell from the video. */
  passed: boolean | null;
  /** Where in the video the step happens, in seconds. */
  atSec?: number;
  note?: string;
}

/** Facts about the recording that the submission doesn't store yet. Carrier is submissions.asnOrg. */
export interface RecordingFacts {
  city: string;
  device: string;
  /** IANA zone of the tester's network, to print the local time of recording. */
  timeZone: string;
}

/** What a client may see about a tester: public reputation only. */
export interface TesterCard {
  handle: string;
  level: TesterLevel;
  /** 0–1. */
  approvalRate: number;
  videosApproved: number;
}

/** Per submission: submissions.stepResults + recording facts + the tester's public card. */
export interface CheckReport {
  submissionId: string;
  steps: StepResult[];
  recording: RecordingFacts;
  tester: TesterCard;
}

/** Computed from the tester's submissions and payouts. */
export interface Reputation {
  videosSent: number;
  videosApproved: number;
  approvalRate: number;
  totalEarnedUsd: number;
  level: TesterLevel;
}

/** users.testerProfile plus the computed reputation. */
export interface TesterProfile {
  os: DeviceOs;
  deviceModel: string;
  carrier: string;
  paymentMethods: string[];
  languages: string[];
  payoutWallet?: string;
  telegramLinked: boolean;
  reputation: Reputation;
}

/** Rule-based matching result for one open task. `reason` is set only when it is not for you. */
export interface TaskMatch {
  taskId: string;
  forYou: boolean;
  reason?: string;
}

export interface Earnings {
  corridor: CorridorSymbol;
  weekUsd: number;
  allTimeUsd: number;
  /** Approved or waiting for the client, not paid yet. */
  pendingUsd: number;
}

/** The client's ledger: three numbers. */
export interface ClientBalance {
  availableUsd: number;
  reservedUsd: number;
  spentUsd: number;
}

export const LEVELS: Record<TesterLevel, { label: string; maxRewardUsd: number; maxHolds: number }> = {
  new: { label: "New", maxRewardUsd: 1.5, maxHolds: 1 },
  trusted: { label: "Trusted", maxRewardUsd: 2, maxHolds: 3 },
};

/** Approved videos needed to leave the `new` level. */
export const TRUSTED_AFTER = 3;

const OS_LABEL: Record<DeviceOs, string> = { android: "Android", ios: "iPhone" };

export function osLabel(os: DeviceOs) {
  return OS_LABEL[os];
}

/**
 * APP-SPEC matching rule, the one the backend should run: same country, requirements met, reward within level.
 * Returns the first reason it fails, in that order, because the tester sees one reason only.
 */
export function matchTask(
  task: { _id: string; rewardUsdt: number; targetCountryCode: string },
  meta: TaskMeta | undefined,
  profile: TesterProfile,
  networkCountry: string | null,
): TaskMatch {
  const no = (reason: string): TaskMatch => ({ taskId: task._id, forYou: false, reason });
  if (networkCountry && task.targetCountryCode !== networkCountry) return no("Needs a network in its country");
  const required = meta?.requirements;
  if (required?.os && required.os !== profile.os) return no(`Needs ${OS_LABEL[required.os]}`);
  const missing = required?.paymentMethods?.find((method) => !profile.paymentMethods.includes(method));
  if (missing) return no(`Needs ${missing}`);
  if (task.rewardUsdt > LEVELS[profile.reputation.level].maxRewardUsd) {
    return no(`Unlocks after ${TRUSTED_AFTER} approved videos`);
  }
  return { taskId: task._id, forYou: true };
}

/* ---------- hooks ---------- */

function useClientPreview() {
  return useBackend().mode === "preview";
}

function useTesterPreview() {
  return useTesterBackend().mode === "preview";
}

/** Kind, time and requirements for many tasks at once (lists). */
export function useTaskMetas(): Record<string, TaskMeta> | undefined {
  return useTesterPreview() ? PREVIEW_PRODUCT.taskMeta : undefined;
}

/** Same as useTaskMetas, from the client side of the workspace. */
export function useClientTaskMeta(taskId: string): TaskMeta | undefined {
  return useClientPreview() ? PREVIEW_PRODUCT.taskMeta[taskId] : undefined;
}

export function useCheckReport(submissionId: string | undefined): CheckReport | undefined {
  const preview = useClientPreview();
  return preview && submissionId ? PREVIEW_PRODUCT.reports[submissionId] : undefined;
}

/** Reports for every submission the list shows; one query by owner in live mode. */
export function useCheckReports(): Record<string, CheckReport> | undefined {
  return useClientPreview() ? PREVIEW_PRODUCT.reports : undefined;
}

export function useTesterProfile(): TesterProfile | undefined {
  return useTesterPreview() ? PREVIEW_PRODUCT.testerProfile : undefined;
}

export function useEarnings(): Earnings | undefined {
  return useTesterPreview() ? PREVIEW_PRODUCT.earnings : undefined;
}

/** Matches for the open tasks the feed shows. */
export function useTaskMatches(
  tasks: { _id: string; rewardUsdt: number; targetCountryCode: string }[] | undefined,
  networkCountry: string | null,
): Record<string, TaskMatch> | undefined {
  const metas = useTaskMetas();
  const profile = useTesterProfile();
  return useMemo(() => {
    if (!tasks || !metas || !profile) return undefined;
    return Object.fromEntries(tasks.map((task) => [task._id, matchTask(task, metas[task._id], profile, networkCountry)]));
  }, [tasks, metas, profile, networkCountry]);
}

/** How many testers in a country currently meet the requirements. */
export function useMatchingTesters(country: CountryCode, requirements: TaskRequirements): number | undefined {
  const preview = useClientPreview();
  if (!preview) return undefined;
  const base = PREVIEW_PRODUCT.testersByCountry[country];
  const osShare = requirements.os === "ios" ? 0.2 : requirements.os === "android" ? 0.8 : 1;
  const methodShare = (requirements.paymentMethods ?? []).reduce((share) => share * 0.55, 1);
  return Math.floor(base * osShare * methodShare);
}

/** Preview balance: a fixed demo deposit minus what open checks hold and what was paid. */
export function useClientBalance(): ClientBalance | undefined {
  const backend = useBackend();
  const me = backend.useMe();
  const tasks = backend.useTasks();
  const payouts = backend.usePayouts();
  return useMemo(() => {
    if (backend.mode !== "preview" || !me || !tasks || !payouts) return undefined;
    const reservedUsd = tasks
      .filter((task) => task.ownerId === me._id && ["open", "claimed", "in_review"].includes(task.status)
        && task.latestPayout?.status !== "paid")
      .reduce((sum, task) => sum + task.rewardUsdt, 0);
    const spentUsd = payouts.filter((payout) => payout.status === "paid").reduce((sum, payout) => sum + payout.rewardUsdt, 0);
    return { availableUsd: PREVIEW_PRODUCT.depositedUsd - reservedUsd - spentUsd, reservedUsd, spentUsd };
  }, [backend.mode, me, tasks, payouts]);
}
