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
  version: 3;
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

/* Two real screen recordings of the mock shop; each check's poster is a still from its own key moment. */
const PIX = { url: "/preview/feira-boa-pix.mp4", mime: "video/mp4", size: 588_502, duration: 12 };
const CHECKOUT = { url: "/preview/feira-boa-checkout.mp4", mime: "video/mp4", size: 51_389, duration: 11 };
const poster = (name: string) => `/preview/feira-boa-${name}.jpg`;
const ANA_WALLET: Address = "0x7a1F3c0b9E2d54A8C6f1B0e3D9a2C4f6E8b1D3a5";
const RAFA_WALLET: Address = "0x2c9B44e1A07d3F5b8E61c0D2a9F4e7B3c8D15f60";
const LU_WALLET: Address = "0x91d3E0a7C4b8F2e6D5a1B9c3E7f0A4d8C2b6E1f9";

function cleanChecks(nonce: string): Doc<"submissions">["verdictChecks"] {
  return [
    { id: "video_required", label: "", passed: true, severity: "hard", detail: "MP4 recorded on the phone." },
    { id: "nonce_in_frame", label: "", passed: true, severity: "hard", detail: `${nonce} stays on screen for the whole video.` },
    { id: "live_video_authenticity", label: "", passed: true, severity: "hard", detail: "Taps, typing and page changes happen live." },
    { id: "geo_consistency", label: "", passed: true, severity: "hard", detail: "IP located in São Paulo, Brazil." },
    { id: "asn_datacenter", label: "", passed: true, severity: "hard", detail: "Mobile carrier network, not a data center." },
    { id: "network_unverified", label: "", passed: true, severity: "soft", detail: "Network and country detected." },
    { id: "duplicate_hash", label: "", passed: true, severity: "hard", detail: "This file was never submitted before." },
    { id: "prompt_injection_text", label: "", passed: true, severity: "soft", detail: "The note contains no instructions to the agent." },
    { id: "tampering_check", label: "", passed: true, severity: "soft", detail: "One continuous take, no cuts." },
  ];
}

/** Open tasks from other shops in Brazil, so the tester feed looks like a market. Requirements live in product-seed. */
function otherShops(now: number): Doc<"tasks">[] {
  const shop = (n: number, owner: string, fields: Pick<Doc<"tasks">, "title" | "targetUrl" | "checklistPrompt" | "rewardUsdt" | "payoutMode">,
    createdAgo: number, expiresIn: number): Doc<"tasks"> => ({
    _id: `demo_task_${n}` as Id<"tasks">,
    _creationTime: now,
    ownerId: owner as Id<"users">,
    targetCountryCode: "BR",
    corridor: "wBRL",
    visibility: "public",
    linkSecret: n.toString(16).padStart(2, "0").repeat(32),
    proofRequirement: "video_required",
    status: "open",
    expiresAt: now + expiresIn,
    createdAt: now - createdAgo,
    updatedAt: now - createdAgo,
    ...fields,
  });
  return [
    shop(21, "demo_owner_rotafacil", {
      title: "Top up a transit card with Pix",
      targetUrl: "https://rotafacil.app/recarga",
      checklistPrompt: "Log in with your phone number\nChoose a R$ 5 top-up\nPay with Pix and reach the QR code",
      rewardUsdt: 1.5,
      payoutMode: "manual",
    }, 40 * MIN, 47 * HOUR),
    shop(22, "demo_owner_lojaverde", {
      title: "Find the nearest store",
      targetUrl: "https://lojaverde.com.br/lojas",
      checklistPrompt: "Open the store finder\nAllow location\nSay if the nearest store is in your city",
      rewardUsdt: 1,
      payoutMode: "auto",
    }, 42 * HOUR, 5 * HOUR + 40 * MIN),
    shop(23, "demo_owner_clube", {
      title: "Create an account with your CPF",
      targetUrl: "https://clubedolivro.com.br/cadastro",
      checklistPrompt: "Start sign-up\nEnter a CPF and phone number\nConfirm the SMS code",
      rewardUsdt: 1.2,
      payoutMode: "auto",
    }, 3 * HOUR, 20 * HOUR),
    shop(24, "demo_owner_sabor", {
      title: "Pay with Mercado Pago at checkout",
      targetUrl: "https://sabor.delivery/checkout",
      checklistPrompt: "Add any dish\nChoose Mercado Pago\nReach the payment confirmation",
      rewardUsdt: 1.5,
      payoutMode: "manual",
    }, 1 * HOUR, 46 * HOUR),
    shop(25, "demo_owner_lumi", {
      title: "Apple Pay shows on the order page",
      targetUrl: "https://oticalumi.com.br/pedido",
      checklistPrompt: "Add frames to the cart\nOpen the order page\nCheck Apple Pay is offered",
      rewardUsdt: 1.2,
      payoutMode: "auto",
    }, 6 * HOUR, 30 * HOUR),
    shop(26, "demo_owner_casadoce", {
      title: "Full checkout with a Nubank card",
      targetUrl: "https://casadoce.com.br/checkout",
      checklistPrompt: "Add a cake to the cart\nPay with a Nubank card\nCheck the order email arrives",
      rewardUsdt: 2,
      payoutMode: "manual",
    }, 2 * HOUR, 26 * HOUR),
  ];
}

/**
 * Videos the sample user sent as a tester, for other clients' tasks on the same mock shop (its stills are the only
 * real frames here): two paid, one waiting for its client, one the client turned down. Matches the seeded reputation.
 */
function testerHistory(now: number, me: Id<"users">) {
  const owner = "demo_owner_past" as Id<"users">;
  const wallet: Address = "0x4444444444444444444444444444444444444444";
  const entry = (n: number, fields: {
    title: string; path: string; rewardUsdt: number; ago: number; frame: string;
    status: Doc<"tasks">["status"]; paid?: boolean; submission?: Partial<PreviewSubmission>;
    countryCode?: Doc<"tasks">["targetCountryCode"]; corridor?: Doc<"tasks">["corridor"]; fxRate?: number; asnOrg?: string;
  }) => {
    const taskId = `demo_task_${n}` as Id<"tasks">;
    const claimId = `demo_claim_${n}` as Id<"claims">;
    const submissionId = `demo_submission_${n}` as Id<"submissions">;
    const at = now - fields.ago;
    const countryCode = fields.countryCode ?? "BR";
    const corridor = fields.corridor ?? "wBRL";
    const fxRate = fields.fxRate ?? 5.53;
    const localAmount = Math.round(fields.rewardUsdt * fxRate * 100) / 100;
    const task: Doc<"tasks"> = {
      _id: taskId, _creationTime: now, ownerId: owner, title: fields.title, targetUrl: `https://feiraboa.shop/${fields.path}`,
      targetCountryCode: countryCode, corridor, checklistPrompt: "Open the page\nDo the task\nSay what you saw",
      rewardUsdt: fields.rewardUsdt, visibility: "public", linkSecret: n.toString(16).padStart(2, "0").repeat(32),
      payoutMode: "manual", proofRequirement: "video_required", status: fields.status, activeClaimId: claimId,
      expiresAt: at + 2 * DAY, createdAt: at - 3 * HOUR, updatedAt: at,
    };
    const claim: Doc<"claims"> = {
      _id: claimId, _creationTime: now, taskId, testerId: me, nonce: "CQ-4TNV-K8WD", status: "submitted",
      expiresAt: at + 5 * MIN, createdAt: at - 15 * MIN,
    };
    const submission: PreviewSubmission = {
      _id: submissionId, _creationTime: now, taskId, claimId, testerId: me, testerHandle: "alex.sp", testerWallet: wallet,
      testerNotes: "", videoStorageId: "demo_video" as Id<"_storage">, videoMimeType: PIX.mime, videoSizeBytes: PIX.size,
      videoDurationSec: PIX.duration, videoSha256: n.toString(16).padStart(2, "0").repeat(32), countryCode,
      asnOrg: fields.asnOrg ?? "Vivo (Telefônica Brasil)", verdictStatus: "approved", verdictChecks: cleanChecks("CQ-4TNV-K8WD"),
      videoUrl: PIX.url, screenshotUrl: poster(fields.frame), createdAt: at, ...fields.submission,
    };
    const payout: Doc<"payouts"> | null = fields.paid ? {
      _id: `demo_payout_${n}` as Id<"payouts">, _creationTime: now, taskId, submissionId, testerId: me, ownerId: owner,
      recipientWallet: wallet, corridor, rewardUsdt: fields.rewardUsdt, localAmount, fxRate, status: "paid",
      txHash: `0x${String(n).padStart(2, "0")}a7d3e9b1c5f20846d7a3e1b9c5f2084a6d7e3b1c9f5a2084d6e7b3a1c9f52e`,
      createdAt: at + 2 * HOUR, updatedAt: at + 2 * HOUR,
    } : null;
    return { task, claim, submission, payout };
  };
  const entries = [
    entry(31, { title: "Pay with Pix and reach the QR code", path: "checkout", rewardUsdt: 1.5, ago: 3 * HOUR, frame: "pix-qr", status: "in_review" }),
    entry(32, { title: "Delivery shows after you enter a CEP", path: "carrinho", rewardUsdt: 1.2, ago: 2 * DAY + 4 * HOUR, frame: "pix-cep", status: "paid", paid: true, submission: { reviewDecision: "approved" } }),
    entry(33, { title: "Search finds the right coffee", path: "busca", rewardUsdt: 1.2, ago: 5 * DAY + 1 * HOUR, frame: "pix-search", status: "paid", paid: true, countryCode: "ID", corridor: "IDRX", fxRate: 18_450, asnOrg: "Telkomsel", submission: { reviewDecision: "approved" } }),
    entry(34, { title: "Cookie bar doesn’t cover the pay button", path: "carrinho", rewardUsdt: 1.2, ago: 9 * DAY, frame: "checkout-cookie", status: "expired", submission: { reviewDecision: "rejected", reviewNote: "The video stops before the pay button." } }),
  ];
  return {
    tasks: entries.map((item) => item.task),
    claims: entries.map((item) => item.claim),
    submissions: entries.map((item) => item.submission),
    payouts: entries.flatMap((item) => item.payout ? [item.payout] : []),
  };
}

export function createPreviewSeed(now: number): PreviewState {
  const user = "demo_user" as Id<"users">;
  const task = (n: number) => `demo_task_${n}` as Id<"tasks">;
  const claim = (n: number) => `demo_claim_${n}` as Id<"claims">;
  const submission = (n: number) => `demo_submission_${n}` as Id<"submissions">;
  const video = "demo_video" as Id<"_storage">;
  const history = testerHistory(now, user);

  const baseTask = {
    _creationTime: now,
    ownerId: user,
    proofRequirement: "video_required",
    updatedAt: now,
  } as const;

  // Link secrets only need to be unique 64-char hex strings in the preview.
  const secret = (n: number) => n.toString(16).padStart(2, "0").repeat(32);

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
      _id: task(9),
      title: "Pix button stays visible on small phones",
      targetUrl: "https://feiraboa.shop/carrinho",
      targetCountryCode: "BR",
      corridor: "wBRL",
      checklistPrompt: "Add a coffee to the cart\nEnter any CEP\nCheck Pagar com Pix is visible without scrolling\nPay with Pix",
      rewardUsdt: 1.2,
      visibility: "public",
      linkSecret: secret(9),
      payoutMode: "manual",
      status: "in_review",
      activeClaimId: claim(9),
      expiresAt: now + 40 * HOUR,
      createdAt: now - 5 * HOUR,
    },
    {
      ...baseTask,
      _id: task(10),
      title: "Pix discount shows in the cart",
      targetUrl: "https://feiraboa.shop/carrinho",
      targetCountryCode: "BR",
      corridor: "wBRL",
      checklistPrompt: "Add a coffee to the cart\nOpen the cart\nCheck the 5% Pix discount is applied",
      rewardUsdt: 1,
      visibility: "public",
      linkSecret: secret(10),
      payoutMode: "manual",
      status: "in_review",
      activeClaimId: claim(10),
      expiresAt: now + 30 * HOUR,
      createdAt: now - 20 * HOUR,
    },
    {
      ...baseTask,
      _id: task(11),
      title: "Checkout works on 3G",
      targetUrl: "https://feiraboa.shop/checkout",
      targetCountryCode: "BR",
      corridor: "wBRL",
      checklistPrompt: "Switch the phone to 3G\nAdd a coffee to the cart\nEnter a CEP\nReach the Pix QR code",
      rewardUsdt: 1.2,
      visibility: "public",
      linkSecret: secret(11),
      payoutMode: "auto",
      status: "in_review",
      activeClaimId: claim(11),
      expiresAt: now + 44 * HOUR,
      createdAt: now - 4 * HOUR,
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
      _id: task(12),
      title: "Product photo loads on mobile data",
      targetUrl: "https://feiraboa.shop/cafe-mogiana",
      targetCountryCode: "BR",
      corridor: "wBRL",
      checklistPrompt: "Turn off Wi-Fi\nOpen the coffee page\nSay how long the photo takes to show",
      rewardUsdt: 1,
      visibility: "public",
      linkSecret: secret(12),
      payoutMode: "auto",
      status: "paid",
      activeClaimId: claim(12),
      expiresAt: now - 1 * DAY,
      createdAt: now - 4 * DAY,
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
    // Other shops' open tasks in Brazil: the tester feed shows them, the client workspace (owner = demo_user) doesn't.
    ...otherShops(now),
    ...history.tasks,
  ];

  const claims: Doc<"claims">[] = [
    { _id: claim(1), _creationTime: now, taskId: task(1), nonce: "CQ-7KQM-X3PA", status: "submitted", expiresAt: now - 30 * MIN, createdAt: now - 50 * MIN },
    { _id: claim(9), _creationTime: now, taskId: task(9), nonce: "CQ-7KQM-X3PA", status: "submitted", expiresAt: now - 2 * HOUR, createdAt: now - 2 * HOUR - 20 * MIN },
    { _id: claim(10), _creationTime: now, taskId: task(10), nonce: "CQ-7KQM-X3PA", status: "submitted", expiresAt: now - 3 * HOUR, createdAt: now - 3 * HOUR - 20 * MIN },
    { _id: claim(11), _creationTime: now, taskId: task(11), nonce: "CQ-7KQM-X3PA", status: "submitted", expiresAt: now - 1 * MIN, createdAt: now - 21 * MIN },
    { _id: claim(2), _creationTime: now, taskId: task(2), nonce: "CQ-P4ZR-8HNE", status: "held", expiresAt: now + 14 * MIN + 20_000, createdAt: now - 6 * MIN },
    { _id: claim(4), _creationTime: now, taskId: task(4), nonce: "CQ-7KQM-X3PA", status: "submitted", expiresAt: now - 3 * DAY + 40 * MIN, createdAt: now - 3 * DAY + 20 * MIN },
    { _id: claim(12), _creationTime: now, taskId: task(12), nonce: "CQ-7KQM-X3PA", status: "submitted", expiresAt: now - 4 * DAY + 40 * MIN, createdAt: now - 4 * DAY + 20 * MIN },
    { _id: claim(7), _creationTime: now, taskId: task(7), nonce: "CQ-9MBX-R7LK", status: "submitted", expiresAt: now - 9 * DAY + 40 * MIN, createdAt: now - 9 * DAY + 20 * MIN },
  ];

  const baseSubmission = {
    _creationTime: now,
    videoStorageId: video,
    videoMimeType: PIX.mime,
    videoSizeBytes: PIX.size,
    videoDurationSec: PIX.duration,
    countryCode: "BR",
    asnOrg: "Vivo (Telefônica Brasil)",
    videoUrl: PIX.url,
  } as const;

  const checkoutVideo = {
    videoSizeBytes: CHECKOUT.size,
    videoDurationSec: CHECKOUT.duration,
    videoUrl: CHECKOUT.url,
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
      screenshotUrl: poster("pix-qr"),
      createdAt: now - 40 * MIN,
    },
    {
      ...baseSubmission,
      ...checkoutVideo,
      _id: submission(9),
      taskId: task(9),
      claimId: claim(9),
      testerHandle: "lu.campinas",
      testerWallet: LU_WALLET,
      testerNotes: "On my phone the cookie bar sits right over Pagar com Pix. I had to tap Aceitar before I could pay.",
      videoSha256: "c3d5f7b9e2a4c6d8f0b9b1f0c7e2a4d6f8b3e5a7c9d1f2b4e6a8c0d2f4b6e8a1",
      verdictStatus: "needs_review",
      verdictChecks: cleanChecks("CQ-7KQM-X3PA"),
      aiSummary: "Cart and CEP work. When the cart opens, the cookie bar covers Pagar com Pix on a 6.5-inch screen; the button is only reachable after tapping Aceitar. Payment then completes and the QR code appears.",
      asnOrg: "TIM Brasil",
      screenshotUrl: poster("checkout-cookie"),
      createdAt: now - 2 * HOUR,
    },
    {
      ...baseSubmission,
      _id: submission(10),
      taskId: task(10),
      claimId: claim(10),
      testerHandle: "rafa.bh",
      testerWallet: RAFA_WALLET,
      testerNotes: "Discount shows as − R$ 1,75 under Desconto Pix.",
      videoSha256: "e8a1c3d5f7b9e2a4c6d8f0b9b1f0c7e2a4d6f8b3e5a7c9d1f2b4e6a8c0d2f4b6",
      verdictStatus: "approved",
      verdictChecks: cleanChecks("CQ-7KQM-X3PA"),
      aiSummary: "The cart lists Café Mogiana at R$ 34,90 with a Pix discount of R$ 1,75, total R$ 33,15.",
      reviewDecision: "approved",
      asnOrg: "Claro Brasil",
      screenshotUrl: poster("pix-cep"),
      createdAt: now - 3 * HOUR,
    },
    {
      ...baseSubmission,
      ...checkoutVideo,
      _id: submission(11),
      taskId: task(11),
      claimId: claim(11),
      testerHandle: "ana.sp",
      testerWallet: ANA_WALLET,
      testerNotes: "Switched to 3G in settings. Slower but everything loaded.",
      videoSha256: "f0b9b1f0c7e2a4d6f8b3e5a7c9d1f2b4e6a8c0d2f4b6e8a1c3d5f7b9e2a4c6d8",
      verdictStatus: "pending",
      verdictChecks: [],
      screenshotUrl: poster("checkout"),
      createdAt: now - 2 * MIN,
    },
    {
      ...baseSubmission,
      _id: submission(4),
      taskId: task(4),
      claimId: claim(4),
      testerHandle: "rafa.bh",
      testerWallet: RAFA_WALLET,
      testerNotes: "Total shows R$ 43,05 with the Pix discount. Everything in reais.",
      videoSha256: "4e6a8c0d2f4b6e8a1c3d5f7b9e2a4c6d8f0b9b1f0c7e2a4d6f8b3e5a7c9d1f2b",
      verdictStatus: "approved",
      verdictChecks: cleanChecks("CQ-7KQM-X3PA"),
      aiSummary: "The cart total is shown in reais (R$ 43,05) and the Pix discount applies.",
      reviewDecision: "approved",
      asnOrg: "Claro Brasil",
      screenshotUrl: poster("pix-cart"),
      createdAt: now - 3 * DAY + 35 * MIN,
    },
    {
      ...baseSubmission,
      _id: submission(12),
      taskId: task(12),
      claimId: claim(12),
      testerHandle: "lu.campinas",
      testerWallet: LU_WALLET,
      testerNotes: "Photo came up in about a second on 4G.",
      videoSha256: "a4c6d8f0b9b1f0c7e2a4d6f8b3e5a7c9d1f2b4e6a8c0d2f4b6e8a1c3d5f7b9e2",
      verdictStatus: "approved",
      verdictChecks: cleanChecks("CQ-7KQM-X3PA"),
      aiSummary: "The coffee page and its photo load within about a second on a mobile network.",
      asnOrg: "TIM Brasil",
      screenshotUrl: poster("pix"),
      createdAt: now - 4 * DAY + 35 * MIN,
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
      screenshotUrl: poster("pix-search"),
      createdAt: now - 9 * DAY + 35 * MIN,
    },
  ];

  const paid = (n: number, wallet: Address, rewardUsdt: number, at: number): Doc<"payouts"> => {
    const localAmount = Math.round(rewardUsdt * 5.53 * 100) / 100;
    return {
      _id: `demo_payout_${n}` as Id<"payouts">,
      _creationTime: now,
      taskId: task(n),
      submissionId: submission(n),
      ownerId: user,
      recipientWallet: wallet,
      corridor: "wBRL",
      rewardUsdt,
      localAmount,
      fxRate: 5.53,
      status: "paid",
      // Made-up hashes, so the history and receipts have a tx link to show.
      txHash: `0x${String(n).padStart(2, "0")}c9b4e1f07a3d62b8e5c04f9a17d3b6e2${"8f41a0c5d9e7b3f2a6c1e4d8b0f7a5c3".slice(0, 30)}`,
      ripioUrl: buildRipioOffRampUrl({ corridor: "wBRL", humanAmount: localAmount.toFixed(2), recipientAddress: wallet }) ?? undefined,
      createdAt: at,
      updatedAt: at,
    };
  };

  const payouts: Doc<"payouts">[] = [
    {
      ...paid(10, RAFA_WALLET, 1, now - 2 * HOUR),
      status: "failed",
      txHash: undefined,
      ripioUrl: undefined,
      failureReason: "The Celo node didn’t answer before the send. Nothing left your balance.",
    },
    paid(4, RAFA_WALLET, 1, now - 3 * DAY + 2 * HOUR),
    paid(12, LU_WALLET, 1, now - 4 * DAY + 1 * HOUR),
    paid(7, ANA_WALLET, 1.2, now - 9 * DAY + 1 * HOUR),
  ];

  return {
    version: 3,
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
    claims: [...claims, ...history.claims],
    submissions: [...submissions, ...history.submissions],
    payouts: [...payouts, ...history.payouts],
  };
}
