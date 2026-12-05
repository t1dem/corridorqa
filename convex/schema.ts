import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  authProviderValidator,
  estMinutesValidator,
  recordingFactsValidator,
  stepResultValidator,
  taskKindValidator,
  taskRequirementsValidator,
  testerSetupFields,
  corridorValidator,
  countryCodeValidator,
  payoutModeValidator,
  proofRequirementValidator,
  roleValidator,
  taskStatusValidator,
  visibilityValidator,
} from "./lib/validators";

export default defineSchema({
  users: defineTable({
    tokenIdentifier: v.string(),
    email: v.string(),
    name: v.string(),
    avatarUrl: v.optional(v.string()),
    authProvider: authProviderValidator,
    activeRole: roleValidator,
    projectName: v.optional(v.string()),
    projectUrl: v.optional(v.string()),
    contactHandle: v.optional(v.string()),
    countryCode: v.optional(countryCodeValidator),
    connectedWallet: v.optional(v.string()),
    payoutAddress: v.optional(v.string()),
    testerProfile: v.optional(v.object(testerSetupFields)),
    testerStats: v.optional(v.object({
      videosSent: v.number(),
      videosApproved: v.number(),
      totalEarnedUnits: v.number(),
      pendingUnits: v.number(),
    })),
    lastSeenAt: v.optional(v.number()),
    telegramTesterEnabled: v.optional(v.boolean()),
    telegramClientEnabled: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_tokenIdentifier", ["tokenIdentifier"])
    .index("by_country", ["countryCode"])
    .index("by_country_lastSeenAt", ["countryCode", "lastSeenAt"]),

  telegramLinks: defineTable({
    userId: v.id("users"),
    chatId: v.string(),
    startUpdateId: v.optional(v.number()),
    startMessageDate: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_chat", ["chatId"]),

  telegramLinkCodes: defineTable({
    userId: v.id("users"),
    codeHash: v.string(),
    expiresAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_codeHash", ["codeHash"]),

  telegramWebhookUpdates: defineTable({
    chatId: v.string(),
    updateId: v.number(),
  }).index("by_chat", ["chatId"]),

  telegramChatStops: defineTable({
    chatId: v.string(),
    messageDate: v.optional(v.number()),
    updateId: v.number(),
  }).index("by_chat", ["chatId"]),

  walletPolicies: defineTable({
    ownerId: v.id("users"),
    linkedWalletAddress: v.optional(v.string()),
    maxPerTaskUsdt: v.number(),
    weeklyCapUsdt: v.number(),
    allowedCorridors: v.array(corridorValidator),
    defaultPayoutMode: payoutModeValidator,
    paused: v.boolean(),
    updatedAt: v.number(),
  }).index("by_owner", ["ownerId"]),

  verifiedWallets: defineTable({
    ownerId: v.id("users"),
    address: v.string(),
    linkedAfterBlock: v.int64(),
    lastDepositCheckAt: v.optional(v.number()),
  })
    .index("by_owner", ["ownerId"])
    .index("by_address", ["address"]),

  walletLinkChallenges: defineTable({
    ownerId: v.id("users"),
    address: v.string(),
    nonce: v.string(),
    expiresAt: v.number(),
  }).index("by_owner", ["ownerId"]),

  depositCursors: defineTable({
    treasury: v.string(),
    nextBlock: v.int64(),
  }).index("by_treasury", ["treasury"]),

  treasuryTransfers: defineTable({
    txHash: v.string(),
    logIndex: v.number(),
    blockNumber: v.int64(),
    treasury: v.string(),
    sender: v.string(),
    amountUnits: v.int64(),
    ownerId: v.optional(v.id("users")),
    recordedAt: v.number(),
  }).index("by_tx_log", ["txHash", "logIndex"]),

  clientBalances: defineTable({
    ownerId: v.id("users"),
    availableUnits: v.int64(),
    reservedUnits: v.int64(),
    spentUnits: v.int64(),
  }).index("by_owner", ["ownerId"]),

  ledgerEntries: defineTable({
    ownerId: v.id("users"),
    kind: v.union(
      v.literal("deposit"), v.literal("reserve"), v.literal("release"), v.literal("spend"), v.literal("adjustment"),
      v.literal("withdraw"),
    ),
    amountUnits: v.int64(),
    taskId: v.optional(v.id("tasks")),
    taskTitle: v.optional(v.string()),
    txHash: v.optional(v.string()),
    withdrawalId: v.optional(v.id("withdrawals")),
    recordedAt: v.number(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_owner_kind", ["ownerId", "kind"])
    .index("by_tx", ["txHash"]),

  // A client asking for their unspent balance back. The deposit wallet's key is offline, so the operator
  // sends the money by hand and the app checks that transfer on Celo before marking it paid.
  withdrawals: defineTable({
    ownerId: v.id("users"),
    amountUnits: v.int64(),
    toAddress: v.string(),
    status: v.union(v.literal("requested"), v.literal("paid"), v.literal("cancelled")),
    requestedAt: v.number(),
    txHash: v.optional(v.string()),
    settledAt: v.optional(v.number()),
  })
    .index("by_owner", ["ownerId"])
    .index("by_status", ["status"])
    .index("by_tx", ["txHash"]),

  // Watching the payout wallet: how far the approval scan got and when the low-float alert last fired.
  payoutWatch: defineTable({
    wallet: v.string(),
    nextBlock: v.int64(),
    lowFloatAlertAt: v.optional(v.number()),
  }).index("by_wallet", ["wallet"]),

  tasks: defineTable({
    ownerId: v.id("users"),
    title: v.string(),
    targetUrl: v.string(),
    targetCountryCode: countryCodeValidator,
    corridor: corridorValidator,
    checklistPrompt: v.string(),
    kind: v.optional(taskKindValidator),
    estMinutes: v.optional(estMinutesValidator),
    requirements: v.optional(taskRequirementsValidator),
    rewardUsdt: v.number(),
    visibility: visibilityValidator,
    linkSecret: v.string(),
    payoutMode: payoutModeValidator,
    proofRequirement: proofRequirementValidator,
    status: taskStatusValidator,
    activeClaimId: v.optional(v.id("claims")),
    rewardReserved: v.optional(v.boolean()),
    reopenedAt: v.optional(v.number()),
    expiresAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_owner_status", ["ownerId", "status"])
    .index("by_visibility_status", ["visibility", "status"])
    .index("by_visibility_status_country", ["visibility", "status", "targetCountryCode"])
    .index("by_linkSecret", ["linkSecret"]),

  claims: defineTable({
    taskId: v.id("tasks"),
    testerId: v.optional(v.id("users")),
    nonce: v.string(),
    guestAccessHash: v.optional(v.string()),
    status: v.union(v.literal("held"), v.literal("submitted"), v.literal("expired"), v.literal("released")),
    expiresAt: v.number(),
    createdAt: v.number(),
    uploadUrlsIssued: v.optional(v.number()),
    verificationAttempts: v.optional(v.number()),
    submissionGraceExpiresAt: v.optional(v.number()),
  })
    .index("by_task", ["taskId"])
    .index("by_tester_status", ["testerId", "status"])
    .index("by_tester_status_expiry", ["testerId", "status", "expiresAt"])
    .index("by_nonce", ["nonce"]),

  submissions: defineTable({
    taskId: v.id("tasks"),
    claimId: v.id("claims"),
    testerId: v.optional(v.id("users")),
    testerHandle: v.string(),
    testerWallet: v.string(),
    testerNotes: v.string(),
    videoStorageId: v.id("_storage"),
    videoMimeType: v.string(),
    videoSizeBytes: v.number(),
    videoDurationSec: v.optional(v.number()),
    videoSha256: v.string(),
    screenshotStorageId: v.optional(v.id("_storage")),
    countryCode: v.optional(countryCodeValidator),
    asnOrg: v.optional(v.string()),
    stepResults: v.optional(v.array(stepResultValidator)),
    recordingFacts: v.optional(recordingFactsValidator),
    verdictStatus: v.union(
      v.literal("pending"), v.literal("approved"), v.literal("needs_review"),
      v.literal("rejected_fraud"), v.literal("rejected_injection"),
    ),
    verdictChecks: v.array(v.object({
      id: v.string(),
      label: v.string(),
      passed: v.boolean(),
      severity: v.union(v.literal("hard"), v.literal("soft")),
      detail: v.string(),
    })),
    aiSummary: v.optional(v.string()),
    localAmount: v.optional(v.number()),
    fxRate: v.optional(v.number()),
    ripioUrl: v.optional(v.string()),
    reviewDecision: v.optional(v.union(v.literal("approved"), v.literal("rejected"))),
    reviewNote: v.optional(v.string()),
    automaticPayoutBlockedReason: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_task", ["taskId"])
    .index("by_claim", ["claimId"])
    .index("by_tester_task", ["testerId", "taskId"])
    .index("by_videoSha256", ["videoSha256"]),

  payouts: defineTable({
    taskId: v.id("tasks"),
    submissionId: v.id("submissions"),
    testerId: v.optional(v.id("users")),
    ownerId: v.id("users"),
    recipientWallet: v.string(),
    corridor: corridorValidator,
    rewardUsdt: v.number(),
    localAmount: v.optional(v.number()),
    fxRate: v.optional(v.number()),
    status: v.union(v.literal("settling"), v.literal("paid"), v.literal("failed")),
    attempt: v.optional(v.number()),
    attemptStartedAt: v.optional(v.number()),
    settlementQueueSteps: v.optional(v.number()),
    settlementQueuedAt: v.optional(v.number()),
    sendStartedAt: v.optional(v.number()),
    callsId: v.optional(v.string()),
    txHash: v.optional(v.string()),
    firmBuyAmountRaw: v.optional(v.string()),
    firmTakerPaysRaw: v.optional(v.string()),
    textileOrderDeadlineMs: v.optional(v.number()),
    sendBlockNumber: v.optional(v.number()),
    sendTreasury: v.optional(v.string()),
    priorSends: v.optional(v.array(v.object({
      sendStartedAt: v.optional(v.number()),
      callsId: v.optional(v.string()),
      txHash: v.optional(v.string()),
      sendTreasury: v.optional(v.string()),
      markedUnsentAt: v.number(),
    }))),
    ripioUrl: v.optional(v.string()),
    error: v.optional(v.string()),
    failureReason: v.optional(v.string()),
    spentUsdt: v.optional(v.number()),
    relayFeeUsdt: v.optional(v.number()),
    attributionTagVerified: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_task", ["taskId"])
    .index("by_submission", ["submissionId"])
    .index("by_tester_status_updatedAt", ["testerId", "status", "updatedAt"])
    .index("by_owner_createdAt", ["ownerId", "createdAt"])
    .index("by_owner_status_updatedAt", ["ownerId", "status", "updatedAt"])
    .index("by_owner_status_sendStartedAt", ["ownerId", "status", "sendStartedAt"])
    .index("by_owner_status_callsId", ["ownerId", "status", "callsId"])
    .index("by_owner_status_txHash", ["ownerId", "status", "txHash"])
    .index("by_status_txHash", ["status", "txHash"])
    .index("by_status_updatedAt", ["status", "updatedAt"]),

  evidenceLimits: defineTable({
    scope: v.string(),
    count: v.number(),
    resetsAt: v.number(),
  }).index("by_scope", ["scope"]),
});
