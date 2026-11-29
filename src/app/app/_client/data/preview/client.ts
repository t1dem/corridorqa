/** Client side of the preview backend: same shapes as the Convex queries, built from the local store. */

import { ConvexError } from "convex/values";
import { useMemo } from "react";
import { isAddress } from "viem";
import type { Doc, Id } from "../../../../../../convex/_generated/dataModel";
import { generateLinkSecret, validateEvmAddress, validateHttpsUrl } from "../../../../../../convex/lib/auth";
import { checkTaskPolicy, validateAmount, WEEK_MS } from "../../../../../../convex/lib/policy";
import { buildRipioOffRampUrl } from "@/lib/celo-config";
import type { ClientBackend, TaskDetail, TaskSummary } from "../backend";
import type { PreviewState } from "./seed";
import { demoRate, patchTask, requireTask, settleLater, TASK_LIFETIME_MS, useSnapshot, type Store } from "./store";

/** The owner's view of a hold, without the guest token hash and counters (same fields as convex/tasks.ts). */
function ownerClaim(state: PreviewState, task: Doc<"tasks">) {
  const claim = state.claims.find((entry) => entry._id === task.activeClaimId);
  if (!claim) return null;
  const { _id, _creationTime, taskId, testerId, nonce, status, expiresAt, createdAt } = claim;
  return { _id, _creationTime, taskId, testerId, nonce, status, expiresAt, createdAt };
}

function summarize(state: PreviewState, task: Doc<"tasks">): TaskSummary {
  const submissions = state.submissions
    .filter((entry) => entry.taskId === task._id)
    .sort((a, b) => b.createdAt - a.createdAt);
  const latest = submissions[0];
  return {
    ...task,
    activeClaim: ownerClaim(state, task),
    submissionCount: submissions.length,
    latestVerdict: latest ? {
      submissionId: latest._id,
      status: latest.verdictStatus,
      reviewDecision: latest.reviewDecision,
      createdAt: latest.createdAt,
    } : null,
    latestPayout: state.payouts.find((payout) => payout.taskId === task._id) ?? null,
  };
}

function detail(state: PreviewState, taskId: string): TaskDetail | null {
  const task = state.tasks.find((entry) => entry._id === taskId);
  if (!task) return null;
  return {
    ...task,
    activeClaim: ownerClaim(state, task),
    submissions: state.submissions
      .filter((entry) => entry.taskId === task._id)
      .sort((a, b) => b.createdAt - a.createdAt),
    payout: state.payouts.find((payout) => payout.taskId === task._id) ?? null,
  };
}


export function createPreviewBackend(store: Store, onExit: () => void): ClientBackend {
  return {
    mode: "preview",
    useMe: () => useSnapshot(store).me,
    useTasks() {
      const state = useSnapshot(store);
      return useMemo(
        () => [...state.tasks].sort((a, b) => b.createdAt - a.createdAt).map((task) => summarize(state, task)),
        [state],
      );
    },
    useTask(taskId) {
      const state = useSnapshot(store);
      return useMemo(() => detail(state, taskId), [state, taskId]);
    },
    usePolicy() {
      const state = useSnapshot(store);
      return useMemo(() => {
        const weekAgo = Date.now() - WEEK_MS;
        const spentThisWeekUsdt = state.payouts
          .filter((payout) => payout.status === "paid" && payout.createdAt >= weekAgo)
          .reduce((sum, payout) => sum + payout.rewardUsdt, 0);
        return { ...state.policy, spentThisWeekUsdt };
      }, [state]);
    },
    usePayouts() {
      const state = useSnapshot(store);
      return useMemo(() => [...state.payouts].sort((a, b) => b.createdAt - a.createdAt), [state]);
    },

    async createTask(args) {
      const { policy, me } = store.get();
      checkTaskPolicy(policy, args);
      const title = args.title.trim();
      const checklistPrompt = args.checklistPrompt.trim();
      if (!title || !checklistPrompt) throw new ConvexError("Enter a title and checklist.");
      const now = Date.now();
      const taskId = `demo_task_${now}` as Id<"tasks">;
      const task: Doc<"tasks"> = {
        _id: taskId,
        _creationTime: now,
        ownerId: me._id,
        title,
        targetUrl: validateHttpsUrl(args.targetUrl),
        targetCountryCode: args.targetCountryCode,
        corridor: args.corridor,
        checklistPrompt,
        rewardUsdt: args.rewardUsdt,
        visibility: args.visibility,
        linkSecret: generateLinkSecret(),
        payoutMode: args.payoutMode ?? policy.defaultPayoutMode,
        proofRequirement: "video_required",
        status: "open",
        expiresAt: args.expiresAt ?? now + TASK_LIFETIME_MS,
        createdAt: now,
        updatedAt: now,
      };
      store.set((state) => ({ ...state, tasks: [task, ...state.tasks] }));
      return taskId;
    },

    async cancelTask(taskId) {
      const task = requireTask(store.get(), taskId);
      if (task.status === "cancelled") return;
      if (task.status !== "open" && task.status !== "claimed") {
        throw new ConvexError("Only open or claimed tasks can be cancelled.");
      }
      store.set((state) => ({
        ...patchTask(state, taskId, { status: "cancelled", activeClaimId: undefined }),
        claims: state.claims.map((claim) =>
          claim._id === task.activeClaimId && claim.status === "held" ? { ...claim, status: "released" } : claim),
      }));
    },

    async reopenTask(taskId) {
      const state = store.get();
      const task = requireTask(state, taskId);
      if (task.status !== "cancelled" && task.status !== "expired") {
        throw new ConvexError("Only cancelled or expired tasks can be reopened.");
      }
      checkTaskPolicy(state.policy, task);
      store.set((current) => patchTask(current, taskId, {
        status: "open",
        activeClaimId: undefined,
        expiresAt: Date.now() + TASK_LIFETIME_MS,
      }));
    },

    async reviewSubmission({ submissionId, decision, reviewNote }) {
      const state = store.get();
      const submission = state.submissions.find((entry) => entry._id === submissionId);
      if (!submission) throw new ConvexError("Submission not found.");
      const task = requireTask(state, submission.taskId);
      if (state.payouts.some((payout) => payout.taskId === task._id)) {
        throw new ConvexError("This task already has a payout.");
      }
      if (task.status !== "in_review" || (task.activeClaimId && submission.claimId !== task.activeClaimId)
        || submission.reviewDecision) {
        throw new ConvexError("This submission is unavailable for review.");
      }
      const reviewed = (current: PreviewState): PreviewState => ({
        ...current,
        submissions: current.submissions.map((entry) => entry._id === submissionId ? {
          ...entry,
          reviewDecision: decision === "approve" ? "approved" : "rejected",
          reviewNote: reviewNote?.trim() || undefined,
        } : entry),
      });
      if (decision === "reject") {
        // Same as convex/submissions.ts: a rejected video puts the task back on the board for another tester.
        store.set((current) => patchTask(reviewed(current), task._id, {
          status: task.expiresAt > Date.now() ? "open" : "expired",
          activeClaimId: undefined,
        }));
        return;
      }

      checkTaskPolicy(state.policy, task);
      const now = Date.now();
      const reserved = state.payouts
        .filter((payout) => payout.status !== "failed" && payout.createdAt >= now - WEEK_MS)
        .reduce((sum, payout) => sum + payout.rewardUsdt, 0);
      if (reserved + task.rewardUsdt > state.policy.weeklyCapUsdt) {
        throw new ConvexError("This payout would exceed the weekly cap.");
      }
      const payoutId = `demo_payout_${now}` as Id<"payouts">;
      const rate = demoRate(task.corridor);
      const localAmount = Math.round(task.rewardUsdt * rate * 100) / 100;
      store.set((current) => ({
        ...reviewed(current),
        payouts: [{
          _id: payoutId,
          _creationTime: now,
          taskId: task._id,
          submissionId,
          ownerId: task.ownerId,
          recipientWallet: submission.testerWallet,
          corridor: task.corridor,
          rewardUsdt: task.rewardUsdt,
          localAmount,
          fxRate: rate,
          status: "settling",
          ripioUrl: isAddress(submission.testerWallet)
            ? buildRipioOffRampUrl({
              corridor: task.corridor,
              humanAmount: localAmount.toFixed(2),
              recipientAddress: submission.testerWallet,
            }) ?? undefined
            : undefined,
          createdAt: now,
          updatedAt: now,
        }, ...current.payouts],
      }));
      settleLater(store, payoutId, task._id);
    },

    async retryPayout(payoutId) {
      const { me, tasks, payouts, policy } = store.get();
      const payout = payouts.find((entry) => entry._id === payoutId && entry.ownerId === me._id);
      const task = tasks.find((entry) => entry._id === payout?.taskId && entry.ownerId === me._id);
      if (!payout || !task) throw new ConvexError("Payout not found.");
      if (payout.status !== "failed" || task.status !== "in_review") {
        throw new ConvexError("This payout is unavailable for retry.");
      }
      if (payout.sendStartedAt !== undefined || payout.callsId || payout.txHash) {
        throw new ConvexError("The payout may have been sent. Check it manually before making another payment.");
      }
      checkTaskPolicy(policy, payout);
      const now = Date.now();
      const committed = payouts
        .filter((entry) => entry.ownerId === me._id &&
          (entry.status === "settling" || (entry.status === "paid" && entry.updatedAt >= now - WEEK_MS)))
        .reduce((sum, entry) => sum + Math.round(entry.rewardUsdt * 1e6), 0);
      if (committed + Math.round(payout.rewardUsdt * 1e6) > Math.round(policy.weeklyCapUsdt * 1e6)) {
        throw new ConvexError("This payout would exceed the weekly cap.");
      }
      store.set((state) => ({
        ...state,
        payouts: state.payouts.map((entry) => entry._id === payoutId
          ? { ...entry, status: "settling", failureReason: undefined, error: undefined, updatedAt: now }
          : entry),
      }));
      settleLater(store, payoutId, task._id);
    },

    async updatePolicy({ linkedWalletAddress, ...settings }) {
      if (settings.maxPerTaskUsdt !== undefined) validateAmount(settings.maxPerTaskUsdt, 1, 2, "Per-task cap");
      if (settings.weeklyCapUsdt !== undefined) validateAmount(settings.weeklyCapUsdt, 1, 10, "Weekly cap");
      if (settings.allowedCorridors !== undefined && !settings.allowedCorridors.length) {
        throw new ConvexError("Allow at least one corridor.");
      }
      store.set((state) => ({
        ...state,
        policy: {
          ...state.policy,
          ...settings,
          ...(linkedWalletAddress !== undefined && {
            linkedWalletAddress: linkedWalletAddress ? validateEvmAddress(linkedWalletAddress) : undefined,
          }),
          updatedAt: Date.now(),
        },
      }));
    },

    async updateProfile(args) {
      const name = args.name?.trim();
      if (args.name !== undefined && !name) throw new ConvexError("Enter a name.");
      store.set((state) => ({
        ...state,
        me: {
          ...state.me,
          ...(name && { name }),
          ...(args.projectName !== undefined && { projectName: args.projectName?.trim() || undefined }),
          ...(args.projectUrl !== undefined && {
            projectUrl: args.projectUrl ? validateHttpsUrl(args.projectUrl) : undefined,
          }),
          ...(args.contactHandle !== undefined && { contactHandle: args.contactHandle?.trim() || undefined }),
          ...(args.countryCode !== undefined && { countryCode: args.countryCode ?? undefined }),
          ...(args.payoutAddress !== undefined && {
            payoutAddress: args.payoutAddress ? validateEvmAddress(args.payoutAddress) : undefined,
          }),
          ...(args.activeRole !== undefined && { activeRole: args.activeRole }),
          updatedAt: Date.now(),
        },
      }));
    },

    async signOut() {
      onExit();
    },
  };
}
