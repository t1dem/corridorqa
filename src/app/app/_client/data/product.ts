"use client";

/*
 * Product data from APP-SPEC section 2 (the parts marked NEW): types, the matching rule, and hooks over the backends.
 * Each type is a shape one table or one indexed query can return. Screens hide a block while its hook
 * returns undefined; they never show a placeholder.
 */

import { useMemo } from "react";
import { CORRIDOR_TOKENS, type CorridorSymbol } from "@/lib/celo-config";
import {
  LEVELS, NETWORK_UNKNOWN, OS_LABEL, PAYMENT_METHODS, taskMismatch, TRUSTED_AFTER,
  type CountryCode, type DeviceOs, type EstMinutes, type TaskKind, type TaskRequirements, type TesterLevel,
} from "@/lib/tester-product";
import { useBackend } from "./backend";
import { useTesterBackend } from "./tester-backend";
import { PREVIEW_PRODUCT } from "./preview/product-seed";

export type { CountryCode, DeviceOs, EstMinutes, TaskKind, TaskRequirements, TesterLevel };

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
  city?: string;
  device?: string;
  /** IANA zone of the tester's network, to print the local time of recording. */
  timeZone?: string;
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
  /** What paid payouts actually delivered in local money, so the totals match the rows under them. */
  weekLocal: number;
  allTimeLocal: number;
}

export { LEVELS, PAYMENT_METHODS, TRUSTED_AFTER };

export function osLabel(os: DeviceOs) {
  return OS_LABEL[os];
}

/**
 * The APP-SPEC matching rule (src/lib/tester-product.ts, the one the backend runs), for the preview's seed tasks.
 * Returns the first reason it fails, because the tester sees one reason only.
 */
export function matchTask(
  task: { _id: string; rewardUsdt: number; targetCountryCode: string },
  meta: TaskMeta | undefined,
  profile: TesterProfile,
  networkCountry: string | null,
): TaskMatch {
  const reason = taskMismatch({ ...task, requirements: meta?.requirements }, profile, profile.reputation.level, networkCountry);
  return reason ? { taskId: task._id, forYou: false, reason } : { taskId: task._id, forYou: true };
}

/* ---------- hooks ---------- */

/*
 * Each hook reads the backend first. The preview's seed tasks (product-seed.ts) carry values the preview
 * store doesn't compute, so in the preview they fill the gaps; in live mode the backend is the only source.
 */

/** Kind, time and requirements for many tasks at once (lists). */
export function useTaskMetas(countryCode?: CountryCode): Record<string, TaskMeta> | undefined {
  const backend = useTesterBackend();
  const served = backend.useTaskMetas(countryCode);
  const preview = backend.mode === "preview";
  return useMemo(() => preview ? { ...PREVIEW_PRODUCT.taskMeta, ...served } : served, [preview, served]);
}

/** Same as useTaskMetas, for one task on the client side of the workspace. */
export function useClientTaskMeta(taskId: string): TaskMeta | undefined {
  const backend = useBackend();
  const served = backend.useClientTaskMeta?.(taskId);
  return served ?? (backend.mode === "preview" ? PREVIEW_PRODUCT.taskMeta[taskId] : undefined);
}

/** Reports for every submission the list shows; one query by owner in live mode. */
export function useCheckReports(): Record<string, CheckReport> | undefined {
  const backend = useBackend();
  const served = backend.useCheckReports?.();
  const preview = backend.mode === "preview";
  return useMemo(() => preview ? { ...PREVIEW_PRODUCT.reports, ...served } : served, [preview, served]);
}

export function useCheckReport(submissionId: string | undefined): CheckReport | undefined {
  const reports = useCheckReports();
  return submissionId ? reports?.[submissionId] : undefined;
}

export function useTesterProfile(): TesterProfile | null | undefined {
  const backend = useTesterBackend();
  const served = backend.useTesterProfile();
  if (served !== undefined) return served;
  return backend.mode === "preview" ? PREVIEW_PRODUCT.testerProfile : undefined;
}

export function useEarnings(): Earnings | undefined {
  const backend = useTesterBackend();
  const served = backend.useEarnings();
  const preview = backend.mode === "preview";
  const work = backend.useMyWork();
  const me = backend.useMe();
  // The preview store has no earnings query, so it adds up its own payouts (week by when the video was sent).
  // Local totals always add up the stored payout amounts, never USD at today's rate.
  return useMemo(() => {
    if (!work) return undefined;
    if (served === undefined && (!preview || me === undefined)) return undefined;
    if (served === null && me === undefined) return undefined;
    const corridor = served?.corridor ?? work.submissions.find((entry) => entry.task)?.task?.corridor
      ?? Object.values(CORRIDOR_TOKENS).find((token) => token.countryCode === me?.countryCode)?.symbol ?? "wBRL";
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const earnings: Earnings = { corridor, weekUsd: 0, allTimeUsd: 0, pendingUsd: 0, weekLocal: 0, allTimeLocal: 0 };
    for (const submission of work.submissions) {
      const payout = work.payouts.find((entry) => entry.submissionId === submission._id);
      const rejected = submission.reviewDecision === "rejected" || submission.verdictStatus.startsWith("rejected");
      if (payout?.status === "paid") {
        const local = payout.localAmount ?? payout.rewardUsdt * (payout.fxRate ?? 0);
        earnings.allTimeUsd += payout.rewardUsdt;
        earnings.allTimeLocal += local;
        if ((payout.updatedAt ?? submission.createdAt) >= weekAgo) {
          earnings.weekUsd += payout.rewardUsdt;
          earnings.weekLocal += local;
        }
      } else if (!rejected && payout?.status !== "failed") {
        earnings.pendingUsd += submission.task?.rewardUsdt ?? 0;
      }
    }
    return served ? { ...served, weekLocal: earnings.weekLocal, allTimeLocal: earnings.allTimeLocal } : earnings;
  }, [served, preview, work, me]);
}

/** Matches for the open tasks the feed shows: the backend's, or the same rule run here on the preview seed. */
export function useTaskMatches(
  tasks: { _id: string; rewardUsdt: number; targetCountryCode: string }[] | undefined,
  networkCountry: CountryCode | null,
): Record<string, TaskMatch> | undefined {
  const backend = useTesterBackend();
  const served = backend.useTaskMatches(networkCountry ?? undefined);
  const metas = useTaskMetas(networkCountry ?? undefined);
  const profile = useTesterProfile();
  return useMemo(() => {
    if (networkCountry === null) {
      return tasks ? Object.fromEntries(tasks.map((task) => [
        task._id, { taskId: task._id, forYou: false, reason: NETWORK_UNKNOWN },
      ])) : undefined;
    }
    if (served) return served;
    if (!tasks || !metas || !profile) return undefined;
    return Object.fromEntries(tasks.map((task) => [task._id, matchTask(task, metas[task._id], profile, networkCountry)]));
  }, [served, tasks, metas, profile, networkCountry]);
}

/** How many testers in a country currently meet the requirements. */
export function useMatchingTesters(country: CountryCode, requirements: TaskRequirements): number | undefined {
  const backend = useBackend();
  const served = backend.useMatchingTesters?.(country, requirements);
  if (served !== undefined || backend.mode !== "preview") return served;
  const { testersByCountry, iosShare, methodShare } = PREVIEW_PRODUCT;
  const osShare = requirements.os === "ios" ? iosShare[country] : requirements.os === "android" ? 1 - iosShare[country] : 1;
  const methods = (requirements.paymentMethods ?? []).reduce((share, method) => share * (methodShare[method] ?? 0.5), 1);
  return Math.floor(testersByCountry[country] * osShare * methods);
}
