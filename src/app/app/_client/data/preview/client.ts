/** Client side of the preview backend: same shapes as the Convex queries, built from the local store. */

import { ConvexError } from "convex/values";
import { useMemo } from "react";
import { isAddress, recoverMessageAddress } from "viem";
import type { Doc, Id } from "../../../../../../convex/_generated/dataModel";
import { generateLinkSecret, validateEvmAddress, validateHttpsUrl } from "../../../../../../convex/lib/auth";
import { checkTaskPolicy, startOfUtcWeekMs, validateAmount } from "../../../../../../convex/lib/policy";
import { buildRipioOffRampUrl, CORRIDOR_TOKENS } from "@/lib/celo-config";
import { PREVIEW_PRODUCT } from "./product-seed";
import { supportsPaymentMethods } from "@/lib/tester-product";
import { rewardToUnits, unitsToUsdt, walletLinkMessage } from "@/lib/ledger-money";
import { checklistSteps } from "@/lib/recording-evidence";
import type { ActiveClientBackend, TaskDetail, TaskSummary } from "../backend-core";
import type { PreviewState } from "./seed";
import {
  createPreviewTelegramBackend, demoRate, patchTask, previewBalance, previewCommittedUnits, previewHistory, requirePreviewFunds,
  previewTaskFields, requireTask, settleLater, TASK_LIFETIME_MS, useSnapshot, type PreviewWorkspace, type Store,
} from "./store";

const MAX_CHECKLIST_STEPS = 10;
const MAX_CHECKLIST_STEP_LENGTH = 240;

function requireOwnedTask(state: PreviewState, taskId: Id<"tasks">) {
  const task = requireTask(state, taskId);
  if (task.ownerId !== state.me._id) throw new ConvexError("Task not found.");
  return task;
}

/** The owner's view of a hold, without the guest token hash and counters (same fields as convex/tasks.ts). */
function ownerClaim(state: PreviewState, task: Doc<"tasks">) {
  const claim = state.claims.find((entry) => entry._id === task.activeClaimId);
  if (!claim) return null;
  const { _id, _creationTime, taskId, testerId, nonce, status, expiresAt, createdAt, submissionGraceExpiresAt } = claim;
  return { _id, _creationTime, taskId, testerId, nonce, status, expiresAt, createdAt, submissionGraceExpiresAt };
}

function summarize(state: PreviewState, task: Doc<"tasks">): TaskSummary {
  const submissions = state.submissions
    .filter((entry) => entry.taskId === task._id)
    .sort((a, b) => b.createdAt - a.createdAt);
  const latest = submissions[0];
  return {
    ...task,
    ...previewTaskFields(task),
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
  if (!task || task.ownerId !== state.me._id) return null;
  return {
    ...task,
    ...previewTaskFields(task),
    activeClaim: ownerClaim(state, task),
    submissions: state.submissions
      .filter((entry) => entry.taskId === task._id)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((entry) => ({
        ...entry,
        // Older seeded submissions keep their step results in the sample reports.
        stepResults: entry.stepResults ?? PREVIEW_PRODUCT.reports[entry._id]?.steps,
      })),
    payout: state.payouts.find((payout) => payout.taskId === task._id) ?? null,
  };
}


export function createPreviewBackend(store: Store, onExit: () => void): ActiveClientBackend {
  store.sweep();
  let walletChallenge: { address: string; nonce: string; expiresAt: number; message: string } | undefined;
  return {
    mode: "preview",
    ...createPreviewTelegramBackend(store),
    useMe: () => useSnapshot(store).me,
    useTasks() {
      const state = useSnapshot(store);
      return useMemo(
        () => state.tasks.filter((task) => task.ownerId === state.me._id)
          .sort((a, b) => b.createdAt - a.createdAt).map((task) => summarize(state, task)),
        [state],
      );
    },
    useTask(taskId) {
      const state = useSnapshot(store);
      return useMemo(() => detail(state, taskId), [state, taskId]);
    },
    useClientTaskMeta(taskId) {
      const state = useSnapshot(store);
      return useMemo(() => {
        const task = state.tasks.find((entry) => entry._id === taskId);
        if (!task || task.ownerId !== state.me._id || PREVIEW_PRODUCT.taskMeta[taskId] || task.kind === undefined) return undefined;
        return { taskId, ...previewTaskFields(task) };
      }, [state, taskId]);
    },
    useCheckReports() {
      const state = useSnapshot(store);
      return useMemo(() => {
        const owned = new Set(state.tasks.filter((task) => task.ownerId === state.me._id).map((task) => task._id));
        const reports = state.submissions.flatMap((submission) => {
          if (!owned.has(submission.taskId) || PREVIEW_PRODUCT.reports[submission._id] || !submission.stepResults) return [];
          const { level, approvalRate, videosApproved } = PREVIEW_PRODUCT.testerProfile.reputation;
          return [[submission._id, {
            submissionId: submission._id,
            steps: submission.stepResults,
            recording: submission.recordingFacts ?? {},
            tester: { handle: submission.testerHandle, level, approvalRate, videosApproved },
          }] as const];
        });
        return reports.length ? Object.fromEntries(reports) : undefined;
      }, [state]);
    },
    useMatchingTesters: () => undefined,
    usePolicy() {
      const state = useSnapshot(store);
      return useMemo(() => {
        const weekAgo = startOfUtcWeekMs(Date.now());
        const spentThisWeekUsdt = unitsToUsdt(previewCommittedUnits(state, weekAgo));
        return { ...state.policy, spentThisWeekUsdt };
      }, [state]);
    },
    usePayouts() {
      const state = useSnapshot(store);
      return useMemo(() => state.payouts.filter((payout) => payout.ownerId === state.me._id).sort((a, b) => b.createdAt - a.createdAt), [state]);
    },

    useBalance() {
      const state = useSnapshot(store);
      return useMemo(() => previewBalance(state), [state]);
    },
    useLedgerHistory() {
      const state = useSnapshot(store);
      return useMemo(() => previewHistory(state), [state]);
    },
    async requestWalletLink(input) {
      const state = store.get();
      const address = validateEvmAddress(input).toLowerCase();
      if (state.ledger.linkedWalletAddress && state.ledger.linkedWalletAddress !== address) {
        throw new ConvexError("Your account already has a linked wallet.");
      }
      const nonce = generateLinkSecret();
      const expiresAt = Date.now() + 5 * 60_000;
      const message = walletLinkMessage(state.me._id, address, nonce, expiresAt);
      walletChallenge = { address, nonce, expiresAt, message };
      return { nonce, expiresAt, message };
    },
    async linkWallet({ nonce, signature }) {
      const challenge = walletChallenge;
      if (!challenge || challenge.nonce !== nonce || challenge.expiresAt <= Date.now()) {
        throw new ConvexError("The wallet link request expired. Request a new message.");
      }
      if (signature !== "preview") {
        const signer = await recoverMessageAddress({
          message: challenge.message, signature: signature as `0x${string}`,
        }).catch(() => null);
        if (signer?.toLowerCase() !== challenge.address) {
          throw new ConvexError("The signature does not match the wallet address.");
        }
      }
      if (challenge !== walletChallenge || challenge.expiresAt <= Date.now()) {
        throw new ConvexError("The wallet link request expired. Request a new message.");
      }
      walletChallenge = undefined;
      const { address } = challenge;
      store.set((state) => ({
        ...state,
        ledger: { ...state.ledger, linkedWalletAddress: address },
        policy: { ...state.policy, linkedWalletAddress: address, updatedAt: Date.now() },
      }));
      return { address };
    },
    async requestWithdrawal() {
      throw new ConvexError("The demo has no real money to withdraw.");
    },
    async checkDeposit() {
      const state = store.get();
      if (!state.ledger.linkedWalletAddress) throw new ConvexError("Link a wallet before checking for deposits.");
      const now = Date.now();
      if (state.ledger.lastDepositCheckAt !== undefined && now - state.ledger.lastDepositCheckAt < 60_000) {
        throw new ConvexError("Wait a minute before checking for deposits again.");
      }
      store.set((current) => ({
        ...current,
        ledger: {
          ...current.ledger,
          lastDepositCheckAt: now,
          deposits: [{
            id: `demo_deposit_${now}`,
            amountUnits: rewardToUnits(current.policy.weeklyCapUsdt),
            recordedAt: now,
          }, ...current.ledger.deposits],
        },
      }));
      return { scannedThroughBlock: null };
    },

    async createTask(args) {
      const taskId = `demo_task_${crypto.randomUUID()}` as Id<"tasks">;
      store.set((state) => {
        const { policy, me } = state;
        checkTaskPolicy(policy, args);
        if (CORRIDOR_TOKENS[args.corridor].countryCode !== args.targetCountryCode) {
          throw new ConvexError("Choose the payout token for the task country.");
        }
        const title = args.title.trim();
        const checklistPrompt = args.checklistPrompt.trim();
        if (!title || !checklistPrompt) throw new ConvexError("Enter a title and checklist.");
        const steps = checklistSteps(checklistPrompt);
        if (steps.length > MAX_CHECKLIST_STEPS || steps.some((step) => step.length > MAX_CHECKLIST_STEP_LENGTH)) {
          throw new ConvexError("Use at most 10 steps of 240 characters each.");
        }
        const methods = args.requirements?.paymentMethods ?? [];
        if (new Set(methods).size !== methods.length || !supportsPaymentMethods(args.targetCountryCode, methods)) {
          throw new ConvexError("Choose payment methods available in the task country.");
        }
        const now = Date.now();
        if (previewCommittedUnits(state, startOfUtcWeekMs(now)) + rewardToUnits(args.rewardUsdt) > rewardToUnits(policy.weeklyCapUsdt)) {
          throw new ConvexError("The task reward would exceed the remaining weekly cap.");
        }
        requirePreviewFunds(state, args.rewardUsdt);
        const expiresAt = args.expiresAt ?? now + TASK_LIFETIME_MS;
        if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) throw new ConvexError("Task expiry must be in the future.");
        const task: Doc<"tasks"> = {
          _id: taskId,
          _creationTime: now,
          ownerId: me._id,
          title,
          targetUrl: validateHttpsUrl(args.targetUrl),
          targetCountryCode: args.targetCountryCode,
          corridor: args.corridor,
          checklistPrompt,
          kind: args.kind,
          estMinutes: args.estMinutes,
          requirements: args.requirements,
          rewardUsdt: args.rewardUsdt,
          visibility: args.visibility,
          linkSecret: generateLinkSecret(),
          payoutMode: args.payoutMode ?? policy.defaultPayoutMode,
          proofRequirement: "video_required",
          status: "open",
          expiresAt,
          createdAt: now,
          updatedAt: now,
        };
        return { ...state, tasks: [task, ...state.tasks] };
      });
      return taskId;
    },

    async cancelTask(taskId) {
      const state = store.get();
      const task = requireOwnedTask(state, taskId);
      if (task.status === "cancelled") return;
      const claim = state.claims.find((entry) => entry._id === task.activeClaimId);
      if (claim?.status === "held" && (claim.expiresAt > Date.now() || (claim.submissionGraceExpiresAt ?? 0) > Date.now())) {
        throw new ConvexError("A tester is working on this check. You can cancel after the hold ends.");
      }
      if (task.status === "in_review" && state.submissions.some((submission) => submission.taskId === taskId && !submission.reviewDecision)) {
        throw new ConvexError("A video is waiting for your review. Review it before cancelling.");
      }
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
      const task = requireOwnedTask(state, taskId);
      if (task.status !== "cancelled" && task.status !== "expired") {
        throw new ConvexError("Only cancelled or expired tasks can be reopened.");
      }
      checkTaskPolicy(state.policy, task);
      if (previewCommittedUnits(state, startOfUtcWeekMs(Date.now())) + rewardToUnits(task.rewardUsdt) >
        rewardToUnits(state.policy.weeklyCapUsdt)) {
        throw new ConvexError("The task reward would exceed the remaining weekly cap.");
      }
      requirePreviewFunds(state, task.rewardUsdt);
      store.set((current) => patchTask(current, taskId, {
        status: "open",
        activeClaimId: undefined,
        expiresAt: Date.now() + TASK_LIFETIME_MS,
      }));
    },

    async reviewSubmission({ submissionId, decision, reviewNote }) {
      const review = (state: PreviewWorkspace): PreviewWorkspace => {
        const submission = state.submissions.find((entry) => entry._id === submissionId);
        if (!submission) throw new ConvexError("Submission not found.");
        const task = requireOwnedTask(state, submission.taskId);
        if (state.payouts.some((payout) => payout.submissionId === submissionId || payout.taskId === task._id)) {
          throw new ConvexError("This task already has a payout.");
        }
        // The note is the only place the tester learns why.
        if (decision === "reject" && !reviewNote?.trim()) throw new ConvexError("Tell the tester why you’re rejecting the video.");
        if (task.status !== "in_review" || (task.activeClaimId && submission.claimId !== task.activeClaimId)
          || submission.reviewDecision) {
          throw new ConvexError("This submission is unavailable for review.");
        }
        const reviewed: PreviewWorkspace = {
          ...state,
          submissions: state.submissions.map((entry) => entry._id === submissionId ? {
            ...entry,
            reviewDecision: decision === "approve" ? "approved" : "rejected",
            reviewNote: reviewNote?.trim() || undefined,
          } : entry),
        };
        const now = Date.now();
        if (decision === "reject") {
          // Same as Convex: a rejected video puts the task back on the board for another tester.
          return patchTask(reviewed, task._id, {
            status: task.expiresAt > now ? "open" : "expired",
            activeClaimId: undefined,
          }, now);
        }

        checkTaskPolicy(state.policy, task);
        const committed = previewCommittedUnits(state, startOfUtcWeekMs(now));
        if (committed + rewardToUnits(task.rewardUsdt) > rewardToUnits(state.policy.weeklyCapUsdt)) {
          throw new ConvexError("This payout would exceed the weekly cap.");
        }
        // The balance already includes the in-review task's reserve.
        requirePreviewFunds(state, 0);
        const rate = demoRate(task.corridor);
        const localAmount = Math.round(task.rewardUsdt * rate * 100) / 100;
        return {
          ...reviewed,
          payouts: [{
            _id: `demo_payout_${crypto.randomUUID()}` as Id<"payouts">,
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
          }, ...state.payouts],
        };
      };
      // Serialize reviews across tabs where Web Locks is available. set() reads storage inside the lock.
      const locks = window.navigator?.locks;
      if (locks) {
        await locks.request("corridorqa.preview.review", () => store.set(review));
      } else {
        store.set(review);
      }
      if (decision === "approve") settleLater(store);
    },

    async retryPayout(payoutId) {
      store.set((state) => {
        const { me, tasks, payouts, policy } = state;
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
        const committed = previewCommittedUnits(state, startOfUtcWeekMs(now));
        if (committed + rewardToUnits(payout.rewardUsdt) > rewardToUnits(policy.weeklyCapUsdt)) {
          throw new ConvexError("This payout would exceed the weekly cap.");
        }
        return {
          ...state,
          payouts: state.payouts.map((entry) => entry._id === payoutId
            ? { ...entry, status: "settling", failureReason: undefined, error: undefined, updatedAt: now }
            : entry),
        };
      });
      settleLater(store);
    },

    async cancelPayout(payoutId) {
      // Check the same snapshot that is updated, including writes from other tabs.
      store.set((state) => {
        const { me, tasks, payouts, submissions } = state;
        const payout = payouts.find((entry) => entry._id === payoutId && entry.ownerId === me._id);
        const task = tasks.find((entry) => entry._id === payout?.taskId && entry.ownerId === me._id);
        if (!payout || !task) throw new ConvexError("Payout not found.");
        if (payout.status !== "failed" || task.status !== "in_review") {
          throw new ConvexError("This payout cannot be cancelled.");
        }
        if (payout.sendStartedAt !== undefined || payout.callsId || payout.txHash) {
          throw new ConvexError("The payout may have been sent. Check it manually before making another payment.");
        }
        const submission = submissions.find((entry) => entry._id === payout.submissionId);
        if (!submission || submission.taskId !== task._id || submission.claimId !== task.activeClaimId
          || (submission.verdictStatus !== "approved" && submission.verdictStatus !== "needs_review")
          || submission.reviewDecision === "rejected") {
          throw new ConvexError("This submission is unavailable for review.");
        }
        return {
          ...state,
          tasks: tasks.map((entry) => entry._id === task._id ? { ...entry, updatedAt: Date.now() } : entry),
          submissions: submissions.map((entry) => entry._id === submission._id ? {
            ...entry,
            reviewDecision: undefined,
            reviewNote: undefined,
            automaticPayoutBlockedReason: undefined,
          } : entry),
          payouts: payouts.filter((entry) => entry._id !== payoutId),
        };
      });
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
