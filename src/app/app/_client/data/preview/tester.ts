import { ConvexError } from "convex/values";
import { useMemo } from "react";
import { isAddress } from "viem";
import type { Doc, Id } from "../../../../../../convex/_generated/dataModel";
import { validateEvmAddress } from "../../../../../../convex/lib/auth";
import { TESTER_WORK_HISTORY_LIMIT } from "../../../../../../convex/lib/testerStats";
import { startOfUtcWeekMs, taskPolicyViolation } from "../../../../../../convex/lib/policy";
import { buildRipioOffRampUrl } from "@/lib/celo-config";
import { HOLD_LIMIT, LEVELS, supportsPaymentMethods, taskMismatch } from "@/lib/tester-product";
import { PREVIEW_PRODUCT } from "./product-seed";
import { rewardToUnits } from "@/lib/ledger-money";
import type { PreviewState, PreviewSubmission } from "./seed";
import type { ActiveTesterBackend, MyWork, NetworkStatus, TesterTask } from "../tester-backend";
import {
  CLAIM_MS, createPreviewTelegramBackend, demoRate, patchTask, previewCommittedUnits, previewTaskFields, settleLater, useSnapshot, type Store,
} from "./store";

// In the preview one browser plays both sides, so unlike Convex the tester may take the sample client's own tasks.

const previewNetwork: NetworkStatus = { status: "ok", countryCode: "BR", observedCountry: "BR" };

function publicTask(task: Doc<"tasks">) {
  return {
    _id: task._id,
    title: task.title,
    targetUrl: task.targetUrl,
    targetCountryCode: task.targetCountryCode,
    corridor: task.corridor,
    checklistPrompt: task.checklistPrompt,
    ...previewTaskFields(task),
    rewardUsdt: task.rewardUsdt,
    payoutMode: task.payoutMode,
    proofRequirement: task.proofRequirement,
    expiresAt: task.expiresAt,
    createdAt: task.createdAt,
  };
}

function taskDetails(state: PreviewState, task: Doc<"tasks">) {
  const ownerPaused = task.ownerId === state.me._id && state.policy.paused;
  return { ...publicTask(task), visibility: task.visibility, status: task.status, ownerPaused };
}

function workTaskDetails(task: Doc<"tasks">) {
  return { ...publicTask(task), visibility: task.visibility, status: task.status };
}

function claimDetails(claim: Doc<"claims">) {
  return {
    _id: claim._id, nonce: claim.nonce, expiresAt: claim.expiresAt, status: claim.status,
    submissionGraceExpiresAt: claim.submissionGraceExpiresAt,
  };
}

function payoutDetails(payout: Doc<"payouts">) {
  return {
    _id: payout._id,
    taskId: payout.taskId,
    submissionId: payout.submissionId,
    status: payout.status,
    rewardUsdt: payout.rewardUsdt,
    localAmount: payout.localAmount,
    updatedAt: payout.updatedAt,
    fxRate: payout.fxRate,
    txHash: payout.txHash,
    failureReason: payout.failureReason ?? payout.error,
    ripioUrl: payout.ripioUrl,
  };
}

function testerView(state: PreviewState, task: Doc<"tasks">, claimId?: Id<"claims">, submissionId?: Id<"submissions">): TesterTask {
  const me = state.me._id;
  const claim = state.claims.find((entry) => entry._id === task.activeClaimId) ?? null;
  const activeClaim = claim && (claim._id === claimId || claim.testerId === me)
    ? claimDetails(claim)
    : claim?.status === "held" ? { status: "held" as const } : null;
  const submission = state.submissions
    .filter((entry) => entry.taskId === task._id && (claimId ? entry.claimId === claimId
      : submissionId ? entry._id === submissionId && entry.testerId === me : entry.testerId === me))
    .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
  const payout = submission ? state.payouts.find((entry) => entry.submissionId === submission._id) : undefined;
  // The preview clock is the machine's own; serverNow only mirrors the live query shape.
  return {
    ...taskDetails(state, task),
    activeClaim,
    submission,
    payout: payout ? payoutDetails(payout) : null,
    serverNow: Date.now(),
  };
}

function myWork(state: PreviewState, now: number): MyWork {
  const me = state.me._id;
  const claims = state.claims.flatMap((claim) => {
    const task = state.tasks.find((entry) => entry._id === claim.taskId);
    if (claim.testerId !== me || claim.status !== "held" || claim.expiresAt <= now) return [];
    if (task?.status !== "claimed" || task.activeClaimId !== claim._id) return [];
    return [{ ...claimDetails(claim), task: workTaskDetails(task) }];
  });
  const mine = state.submissions.filter((entry) => entry.testerId === me).sort((a, b) => b.createdAt - a.createdAt).slice(0, TESTER_WORK_HISTORY_LIMIT);
  return {
    claims,
    submissions: mine.map((submission) => {
      const task = state.tasks.find((entry) => entry._id === submission.taskId);
      return { ...submission, task: task ? workTaskDetails(task) : null };
    }),
    payouts: mine.flatMap((submission) => {
      const payout = state.payouts.find((entry) => entry.submissionId === submission._id);
      return payout ? [payoutDetails(payout)] : [];
    }),
  };
}

function claimCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => alphabet[byte % alphabet.length]).join("");
  return `CQ-${code.slice(0, 4)}-${code.slice(4)}`;
}

function requireHeldClaim(state: PreviewState, claimId: Id<"claims">) {
  const claim = state.claims.find((entry) => entry._id === claimId);
  const task = claim && state.tasks.find((entry) => entry._id === claim.taskId);
  if (!claim || claim.status !== "held" || claim.expiresAt <= Date.now()
    || task?.status !== "claimed" || task.activeClaimId !== claimId) {
    throw new ConvexError("This claim is no longer active.");
  }
  return { claim, task };
}

export function createPreviewTesterBackend(store: Store): ActiveTesterBackend {
  return {
    mode: "preview",
    ...createPreviewTelegramBackend(store),
    useMe: () => useSnapshot(store).me,
    useNetwork: () => previewNetwork,
    useOpenTasks(filterCountryCode, networkCountryCode) {
      const state = useSnapshot(store);
      return useMemo(() => {
        const now = Date.now();
        return state.tasks
          .filter((task) => task.visibility === "public" && task.status === "open" && task.expiresAt > now
            && !(task.ownerId === state.me._id && state.policy.paused)
            && (!filterCountryCode || task.targetCountryCode === filterCountryCode))
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((task) => {
            const item = publicTask(task);
            const profile = state.me.testerProfile ?? PREVIEW_PRODUCT.testerProfile;
            const reason = taskMismatch(item, profile, PREVIEW_PRODUCT.testerProfile.reputation.level, networkCountryCode ?? null);
            return { ...item, forYou: reason === undefined, reason };
          });
      }, [state, filterCountryCode, networkCountryCode]);
    },
    useTaskById(taskId, submissionId) {
      const state = useSnapshot(store);
      return useMemo(() => {
        const task = state.tasks.find((entry) => entry._id === taskId);
        if (!task) return null;
        const view = testerView(state, task, undefined, submissionId as Id<"submissions"> | undefined);
        const ownClaim = view.activeClaim && "nonce" in view.activeClaim;
        if (task.visibility !== "public" && !ownClaim) return null;
        // Like getPublicTaskById, someone else's hold is not shown on the public view.
        return ownClaim ? view : { ...view, activeClaim: null };
      }, [state, taskId, submissionId]);
    },
    useTaskByLink(linkSecret, access) {
      const state = useSnapshot(store);
      const claimId = access?.claimId;
      return useMemo(() => {
        const task = state.tasks.find((entry) => entry.linkSecret === linkSecret);
        return task ? testerView(state, task, claimId) : null;
      }, [state, linkSecret, claimId]);
    },
    useMyWork() {
      const state = useSnapshot(store);
      return useMemo(() => myWork(state, Date.now()), [state]);
    },

    useTaskMetas(countryCode) {
      const state = useSnapshot(store);
      return useMemo(() => {
        const entries = state.tasks.flatMap((task) => {
          if ((countryCode && countryCode !== task.targetCountryCode) ||
            PREVIEW_PRODUCT.taskMeta[task._id] || task.kind === undefined) return [];
          return [[task._id, { taskId: task._id, ...previewTaskFields(task) }] as const];
        });
        return { ...PREVIEW_PRODUCT.taskMeta, ...Object.fromEntries(entries) };
      }, [state.tasks, countryCode]);
    },
    useTaskMatches: () => undefined,
    useTesterProfile() {
      const state = useSnapshot(store);
      const setup = state.me.testerProfile;
      return useMemo(() => setup ? {
        ...setup,
        payoutWallet: state.me.payoutAddress,
        telegramLinked: state.telegram.linked,
        reputation: PREVIEW_PRODUCT.testerProfile.reputation,
      } : PREVIEW_PRODUCT.testerProfile, [setup, state.me.payoutAddress, state.telegram.linked]);
    },
    useEarnings: () => undefined,
    async updateTesterProfile({ countryCode, ...profile }) {
      const state = store.get();
      const country = countryCode ?? state.me.countryCode;
      if (!country || !supportsPaymentMethods(country, profile.paymentMethods)) {
        throw new ConvexError("Choose payment methods available in your country.");
      }
      store.set((current) => ({ ...current, me: { ...current.me, countryCode: country, testerProfile: profile } }));
    },

    async claimTask({ taskId, linkSecret }) {
      store.sweep();
      const state = store.get();
      const task = state.tasks.find((entry) => taskId ? entry._id === taskId : entry.linkSecret === linkSecret);
      if (!task || (task.visibility === "link_only" && task.linkSecret !== linkSecret)) {
        throw new ConvexError("Task not found.");
      }
      if (task.ownerId === state.me._id && state.policy.paused) throw new ConvexError("Spending is paused for this task.");
      const now = Date.now();
      if (task.expiresAt <= now) throw new ConvexError("This task has expired.");
      if (task.status !== "open") throw new ConvexError("This task is unavailable.");
      const profile = state.me.testerProfile ?? PREVIEW_PRODUCT.testerProfile;
      const level = PREVIEW_PRODUCT.testerProfile.reputation.level;
      const reason = taskMismatch(publicTask(task), profile, level, previewNetwork.countryCode);
      if (reason) throw new ConvexError(reason);
      const holds = state.claims.filter((claim) =>
        claim.testerId === state.me._id && claim.status === "held" && claim.expiresAt > now,
      );
      if (holds.length >= LEVELS[level].maxHolds) throw new ConvexError(HOLD_LIMIT);

      const claimId = `demo_claim_${crypto.randomUUID()}` as Id<"claims">;
      const claim: Doc<"claims"> = {
        _id: claimId,
        _creationTime: now,
        taskId: task._id,
        testerId: state.me._id,
        nonce: claimCode(),
        status: "held",
        expiresAt: Math.min(now + CLAIM_MS, task.expiresAt),
        createdAt: now,
      };
      store.set((current) => ({
        ...patchTask(current, task._id, { status: "claimed", activeClaimId: claimId }),
        claims: [claim, ...current.claims],
      }));
      // Preview has no guests to tell apart, so there is no claim access token.
      return { claimId, taskId: task._id, nonce: claim.nonce, expiresAt: claim.expiresAt, claimAccessToken: undefined };
    },

    async releaseClaim({ claimId }) {
      const { task } = requireHeldClaim(store.get(), claimId);
      store.set((current) => ({
        ...patchTask(current, task._id, {
          status: task.expiresAt > Date.now() ? "open" : "expired",
          activeClaimId: undefined,
        }),
        claims: current.claims.map((claim) => claim._id === claimId ? { ...claim, status: "released" } : claim),
      }));
    },

    // Mirrors convex/submissions.ts submitForClaim, minus the file upload and the signed verification token.
    async submitVerified(args) {
      if (args.signal?.aborted) throw args.signal.reason;
      const state = store.get();
      const { claim, task } = requireHeldClaim(state, args.claimId);
      const testerWallet = validateEvmAddress(args.testerWallet);
      const testerHandle = args.testerHandle.trim();
      const testerNotes = args.testerNotes.trim();
      if (testerHandle.length < 2) throw new ConvexError("Enter a tester handle of at least two characters.");
      if (testerNotes.length < 5) throw new ConvexError("Enter at least five characters of tester notes.");

      const now = Date.now();
      const duplicate = state.submissions.some((entry) => entry.videoSha256 === args.videoSha256);
      const verdictStatus = duplicate ? "rejected_fraud" : args.verdictStatus;
      const verdictChecks = duplicate ? [
        ...args.verdictChecks.filter((check) => check.id !== "duplicate_hash"),
        {
          id: "duplicate_hash",
          label: "Unique evidence artifact (SHA-256 replay protection)",
          passed: false,
          severity: "hard" as const,
          detail: "This video was already submitted.",
        },
      ] : args.verdictChecks;
      const submissionId = `demo_submission_${now}` as Id<"submissions">;
      const submission: PreviewSubmission = {
        _id: submissionId,
        _creationTime: now,
        taskId: task._id,
        claimId: claim._id,
        testerId: claim.testerId,
        testerHandle,
        testerWallet,
        testerNotes,
        videoStorageId: `demo_video_${now}` as Id<"_storage">,
        videoMimeType: args.videoMimeType,
        videoSizeBytes: args.videoSizeBytes,
        videoDurationSec: args.videoDurationSec,
        videoSha256: args.videoSha256,
        countryCode: args.countryCode,
        asnOrg: args.asnOrg,
        stepResults: args.stepResults,
        recordingFacts: args.recordingFacts,
        verdictStatus,
        verdictChecks,
        aiSummary: args.aiSummary,
        createdAt: now,
        videoUrl: args.previewVideoUrl,
        screenshotUrl: null,
      };

      const rejected = verdictStatus === "rejected_fraud" || verdictStatus === "rejected_injection";
      const taskStatus: Doc<"tasks">["status"] = rejected ? (task.expiresAt > now ? "open" : "expired") : "in_review";
      const { policy } = state;
      const committed = previewCommittedUnits(state, startOfUtcWeekMs(now));
      const autoPay = verdictStatus === "approved" && task.payoutMode === "auto" && !taskPolicyViolation(policy, task)
        && !state.payouts.some((payout) => payout.taskId === task._id)
        && committed + rewardToUnits(task.rewardUsdt) <= rewardToUnits(policy.weeklyCapUsdt);
      const payoutId = autoPay ? `demo_payout_${now}` as Id<"payouts"> : null;
      const localAmount = args.localAmount ?? Math.round(task.rewardUsdt * demoRate(task.corridor) * 100) / 100;

      store.set((current) => ({
        ...patchTask(current, task._id, { status: taskStatus, activeClaimId: rejected ? undefined : claim._id }),
        claims: current.claims.map((entry) => entry._id === claim._id ? { ...entry, status: "submitted" } : entry),
        submissions: [autoPay ? { ...submission, reviewDecision: "approved" } : submission, ...current.submissions],
        payouts: payoutId ? [{
          _id: payoutId,
          _creationTime: now,
          taskId: task._id,
          submissionId,
          ownerId: task.ownerId,
          recipientWallet: testerWallet,
          corridor: task.corridor,
          rewardUsdt: task.rewardUsdt,
          localAmount,
          fxRate: args.fxRate ?? demoRate(task.corridor),
          ripioUrl: args.ripioUrl ?? (isAddress(testerWallet) ? buildRipioOffRampUrl({
            corridor: task.corridor,
            humanAmount: localAmount.toFixed(2),
            recipientAddress: testerWallet,
          }) ?? undefined : undefined),
          status: "settling",
          createdAt: now,
          updatedAt: now,
        }, ...current.payouts] : current.payouts,
      }));
      if (payoutId) settleLater(store, payoutId, task._id);
      return { submissionId, payoutId, taskStatus, verdictStatus };
    },
  };
}
