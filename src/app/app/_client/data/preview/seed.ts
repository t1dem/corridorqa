import type { Doc, Id } from "../../../../../../convex/_generated/dataModel";
import type { Address } from "viem";
import { buildRipioOffRampUrl } from "@/lib/celo-config";

/*
 * Sample data for the preview workspace. Everything here is made up:
 * the shop "Feira Boa", the client "Alex Moreno", tester handles, wallets and amounts.
 * The video is a real screen recording of a mock checkout page made for this preview.
 */

export type PreviewSubmission = Doc<"submissions"> & { videoUrl: string | null; screenshotUrl: string | null };

export interface PreviewState {
  version: 2;
  me: Doc<"users">;
  policy: Doc<"walletPolicies">;
  tasks: Doc<"tasks">[];
  claims: Doc<"claims">[];
  submissions: PreviewSubmission[];
  payouts: Doc<"payouts">[];
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const VIDEO = { url: "/preview/feira-boa-checkout.mp4", poster: "/preview/feira-boa-checkout.jpg", mime: "video/mp4", size: 69_736, duration: 12 };
const ANA_WALLET: Address = "0x7a1F3c0b9E2d54A8C6f1B0e3D9a2C4f6E8b1D3a5";
const RAFA_WALLET: Address = "0x2c9B44e1A07d3F5b8E61c0D2a9F4e7B3c8D15f60";

function cleanChecks(nonce: string): Doc<"submissions">["verdictChecks"] {
  return [
    { id: "video_required", label: "", passed: true, severity: "hard", detail: "12 s MP4 recorded on the phone." },
    { id: "nonce_in_frame", label: "", passed: true, severity: "hard", detail: `${nonce} stays on screen for the whole video.` },
    { id: "live_video_authenticity", label: "", passed: true, severity: "hard", detail: "Taps, typing and page changes happen live." },
    { id: "geo_consistency", label: "", passed: true, severity: "hard", detail: "IP located in São Paulo, Brazil." },
    { id: "asn_datacenter", label: "", passed: true, severity: "hard", detail: "Mobile carrier network, not a data center." },
    { id: "duplicate_hash", label: "", passed: true, severity: "hard", detail: "This file was never submitted before." },
    { id: "prompt_injection_text", label: "", passed: true, severity: "soft", detail: "The note contains no instructions to the agent." },
    { id: "tampering_check", label: "", passed: true, severity: "soft", detail: "One continuous take, no cuts." },
  ];
}

export function createPreviewSeed(now: number): PreviewState {
  const user = "demo_user" as Id<"users">;
  const task = (n: number) => `demo_task_${n}` as Id<"tasks">;
  const claim = (n: number) => `demo_claim_${n}` as Id<"claims">;
  const submission = (n: number) => `demo_submission_${n}` as Id<"submissions">;
  const video = "demo_video" as Id<"_storage">;

  const baseTask = {
    _creationTime: now,
    ownerId: user,
    proofRequirement: "video_required",
    updatedAt: now,
  } as const;

  const tasks: Doc<"tasks">[] = [
    {
      ...baseTask,
      _id: task(1),
      title: "Pay with Pix at checkout",
      targetUrl: "https://feiraboa.shop/checkout",
      targetCountryCode: "BR",
      corridor: "wBRL",
      checklistPrompt: "Add any coffee to the cart\nEnter a São Paulo CEP\nPay with Pix and reach the QR code\nTell me if anything covers a button",
      rewardUsdt: 1.5,
      visibility: "public",
      linkSecret: "a3f9c2e17b4d48e0915c6d2f8e0b7a41c5d3e9f2a6b8c0d1e4f7a2b5c8d9e0f1",
      payoutMode: "manual",
      status: "in_review",
      activeClaimId: claim(1),
      expiresAt: now + 45 * HOUR,
      createdAt: now - 3 * HOUR,
    },
    {
      ...baseTask,
      _id: task(2),
      title: "Sign up with a phone number",
      targetUrl: "https://feiraboa.shop/conta",
      targetCountryCode: "NG",
      corridor: "cNGN",
      checklistPrompt: "Create an account with a +234 number\nCheck that the SMS code arrives\nLog out and log back in",
      rewardUsdt: 1.2,
      visibility: "link_only",
      linkSecret: "7d2e9a4c1f8b3e6d0a5c9f2b7e4d1a8c3f6b9e2d5a0c7f4b1e8d3a6c9f2b5e8",
      payoutMode: "auto",
      status: "claimed",
      activeClaimId: claim(2),
      expiresAt: now + 40 * HOUR,
      createdAt: now - 2 * HOUR,
    },
    {
      ...baseTask,
      _id: task(3),
      title: "Product page on a slow connection",
      targetUrl: "https://feiraboa.shop/cafe-mogiana",
      targetCountryCode: "ID",
      corridor: "IDRX",
      checklistPrompt: "Open the page on mobile data, not Wi-Fi\nSay how long it takes until the photo shows\nScroll to the reviews",
      rewardUsdt: 1,
      visibility: "public",
      linkSecret: "c81e4b7a2d9f0c3e6a1b8d5f2c9e4a7b0d3f6c1e8a5b2d9f4c7e0a3b6d1f8c5",
      payoutMode: "auto",
      status: "open",
      expiresAt: now + 47 * HOUR,
      createdAt: now - 50 * MIN,
    },
    {
      ...baseTask,
      _id: task(8),
      title: "Delivery fee shows before payment",
      targetUrl: "https://feiraboa.shop/frete",
      targetCountryCode: "BR",
      corridor: "wBRL",
      checklistPrompt: "Add any coffee to the cart\nEnter a Rio de Janeiro CEP\nCheck the delivery fee appears before you pay",
      rewardUsdt: 1.2,
      visibility: "public",
      linkSecret: "e5b2c8f1a4d7e0b3c6f9a2d5e8b1c4f7a0d3e6b9c2f5a8d1e4b7c0f3a6d9e2b5",
      payoutMode: "manual",
      status: "open",
      expiresAt: now + 30 * HOUR,
      createdAt: now - 18 * HOUR,
    },
    {
      ...baseTask,
      _id: task(4),
      title: "Cart total shows in reais",
      targetUrl: "https://feiraboa.shop/carrinho",
      targetCountryCode: "BR",
      corridor: "wBRL",
      checklistPrompt: "Add two items\nCheck the total is in R$, not US$\nApply the Pix discount",
      rewardUsdt: 1,
      visibility: "public",
      linkSecret: "e5b2d8f1a4c7e0b3d6f9a2c5e8b1d4f7a0c3e6b9d2f5a8c1e4b7d0f3a6c9e2b5",
      payoutMode: "manual",
      status: "paid",
      activeClaimId: claim(4),
      expiresAt: now + 1 * DAY,
      createdAt: now - 3 * DAY,
    },
    {
      ...baseTask,
      _id: task(5),
      title: "Delivery address in Colombian format",
      targetUrl: "https://feiraboa.shop/entrega",
      targetCountryCode: "CO",
      corridor: "wCOP",
      checklistPrompt: "Enter a Bogotá address with Calle and Carrera\nCheck the form accepts it",
      rewardUsdt: 2,
      visibility: "public",
      linkSecret: "f0a3c6e9b2d5f8a1c4e7b0d3f6a9c2e5b8d1f4a7c0e3b6d9f2a5c8e1b4d7f0a3",
      payoutMode: "manual",
      status: "cancelled",
      expiresAt: now + 2 * DAY,
      createdAt: now - 5 * DAY,
      updatedAt: now - 4 * DAY,
    },
    {
      ...baseTask,
      _id: task(6),
      title: "Promo banner reads well in Spanish",
      targetUrl: "https://feiraboa.shop/promo",
      targetCountryCode: "AR",
      corridor: "wARS",
      checklistPrompt: "Open the home page\nRead the top banner aloud in the video\nSay if anything sounds wrong",
      rewardUsdt: 1,
      visibility: "link_only",
      linkSecret: "b6d9f2a5c8e1b4d7f0a3c6e9b2d5f8a1c4e7b0d3f6a9c2e5b8d1f4a7c0e3b6d9",
      payoutMode: "auto",
      status: "expired",
      expiresAt: now - 4 * DAY,
      createdAt: now - 6 * DAY,
      updatedAt: now - 4 * DAY,
    },
    {
      ...baseTask,
      _id: task(7),
      title: "Search finds “café em grãos”",
      targetUrl: "https://feiraboa.shop/busca",
      targetCountryCode: "BR",
      corridor: "wBRL",
      checklistPrompt: "Search for café em grãos\nOpen the first result",
      rewardUsdt: 1.2,
      visibility: "public",
      linkSecret: "d4f7a0c3e6b9d2f5a8c1e4b7d0f3a6c9e2b5d8f1a4c7e0b3d6f9a2c5e8b1d4f7",
      payoutMode: "auto",
      status: "paid",
      activeClaimId: claim(7),
      expiresAt: now - 7 * DAY,
      createdAt: now - 9 * DAY,
    },
  ];

  const claims: Doc<"claims">[] = [
    { _id: claim(1), _creationTime: now, taskId: task(1), nonce: "CQ-7KQM-X3PA", status: "submitted", expiresAt: now - 30 * MIN, createdAt: now - 50 * MIN },
    { _id: claim(2), _creationTime: now, taskId: task(2), nonce: "CQ-P4ZR-8HNE", status: "held", expiresAt: now + 14 * MIN + 20_000, createdAt: now - 6 * MIN },
    { _id: claim(4), _creationTime: now, taskId: task(4), nonce: "CQ-H2WD-5TQC", status: "submitted", expiresAt: now - 3 * DAY + 40 * MIN, createdAt: now - 3 * DAY + 20 * MIN },
    { _id: claim(7), _creationTime: now, taskId: task(7), nonce: "CQ-9MBX-R7LK", status: "submitted", expiresAt: now - 9 * DAY + 40 * MIN, createdAt: now - 9 * DAY + 20 * MIN },
  ];

  const baseSubmission = {
    _creationTime: now,
    videoStorageId: video,
    videoMimeType: VIDEO.mime,
    videoSizeBytes: VIDEO.size,
    videoDurationSec: VIDEO.duration,
    countryCode: "BR",
    asnOrg: "Vivo (Telefônica Brasil)",
    videoUrl: VIDEO.url,
    screenshotUrl: VIDEO.poster,
  } as const;

  const submissions: PreviewSubmission[] = [
    {
      ...baseSubmission,
      _id: submission(1),
      taskId: task(1),
      claimId: claim(1),
      testerHandle: "ana.sp",
      testerWallet: ANA_WALLET,
      testerNotes: "Pix works end to end. On the cart page a cookie bar covers the bottom of the screen until you tap Aceitar. The QR code showed up right after Pagar com Pix.",
      videoSha256: "9b1f0c7e2a4d6f8b3e5a7c9d1f2b4e6a8c0d2f4b6e8a1c3d5f7b9e2a4c6d8f0b",
      verdictStatus: "approved",
      verdictChecks: cleanChecks("CQ-7KQM-X3PA"),
      aiSummary: "The tester added Café Mogiana to the cart, typed CEP 01310-100 and paid with Pix. Order #48213 and the Pix QR code appeared. A cookie bar covered the lower part of the cart page until it was accepted.",
      createdAt: now - 40 * MIN,
    },
    {
      ...baseSubmission,
      _id: submission(4),
      taskId: task(4),
      claimId: claim(4),
      testerHandle: "rafa.bh",
      testerWallet: RAFA_WALLET,
      testerNotes: "Total shows R$ 33,15 with the Pix discount. Everything in reais.",
      videoSha256: "4e6a8c0d2f4b6e8a1c3d5f7b9e2a4c6d8f0b9b1f0c7e2a4d6f8b3e5a7c9d1f2b",
      verdictStatus: "approved",
      verdictChecks: cleanChecks("CQ-H2WD-5TQC"),
      aiSummary: "The cart total is shown in reais (R$ 33,15) and the Pix discount applies.",
      reviewDecision: "approved",
      createdAt: now - 3 * DAY + 35 * MIN,
    },
    {
      ...baseSubmission,
      _id: submission(7),
      taskId: task(7),
      claimId: claim(7),
      testerHandle: "ana.sp",
      testerWallet: ANA_WALLET,
      testerNotes: "First result is the right coffee.",
      videoSha256: "2a4c6d8f0b9b1f0c7e2a4d6f8b3e5a7c9d1f2b4e6a8c0d2f4b6e8a1c3d5f7b9e",
      verdictStatus: "approved",
      verdictChecks: cleanChecks("CQ-9MBX-R7LK"),
      aiSummary: "Search returns Café Mogiana as the first result.",
      createdAt: now - 9 * DAY + 35 * MIN,
    },
  ];

  const payouts: Doc<"payouts">[] = [
    {
      _id: "demo_payout_4" as Id<"payouts">,
      _creationTime: now,
      taskId: task(4),
      submissionId: submission(4),
      ownerId: user,
      recipientWallet: RAFA_WALLET,
      corridor: "wBRL",
      rewardUsdt: 1,
      localAmount: 5.53,
      fxRate: 5.53,
      status: "paid",
      ripioUrl: buildRipioOffRampUrl({ corridor: "wBRL", humanAmount: "5.53", recipientAddress: RAFA_WALLET }) ?? undefined,
      createdAt: now - 3 * DAY + 2 * HOUR,
      updatedAt: now - 3 * DAY + 2 * HOUR,
    },
    {
      _id: "demo_payout_7" as Id<"payouts">,
      _creationTime: now,
      taskId: task(7),
      submissionId: submission(7),
      ownerId: user,
      recipientWallet: ANA_WALLET,
      corridor: "wBRL",
      rewardUsdt: 1.2,
      localAmount: 6.64,
      fxRate: 5.53,
      status: "paid",
      ripioUrl: buildRipioOffRampUrl({ corridor: "wBRL", humanAmount: "6.64", recipientAddress: ANA_WALLET }) ?? undefined,
      createdAt: now - 9 * DAY + 1 * HOUR,
      updatedAt: now - 9 * DAY + 1 * HOUR,
    },
  ];

  return {
    version: 2,
    me: {
      _id: user,
      _creationTime: now - 30 * DAY,
      tokenIdentifier: "preview",
      email: "alex@feiraboa.shop",
      name: "Alex Moreno",
      authProvider: "google",
      activeRole: "client",
      projectName: "Feira Boa",
      projectUrl: "https://feiraboa.shop",
      contactHandle: "@feiraboa",
      countryCode: "BR",
      createdAt: now - 30 * DAY,
      updatedAt: now - 30 * DAY,
    },
    policy: {
      _id: "demo_policy" as Id<"walletPolicies">,
      _creationTime: now - 30 * DAY,
      ownerId: user,
      maxPerTaskUsdt: 2,
      weeklyCapUsdt: 10,
      allowedCorridors: ["wBRL", "cNGN", "IDRX", "wCOP", "wARS"],
      defaultPayoutMode: "manual",
      paused: false,
      updatedAt: now - 30 * DAY,
    },
    tasks,
    claims,
    submissions,
    payouts,
  };
}
