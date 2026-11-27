import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { isAddress, parseUnits, type Address } from "viem";
import { z } from "zod";
import { evaluatePolicyPreFlight } from "@/lib/altana-policy";
import { ACTIVE_CORRIDORS, USDT_DECIMALS, buildRipioOffRampUrl } from "@/lib/celo-config";
import { verifyGeoQaSubmission } from "@/lib/fraud-verifier";
import { getTreasuryWalletAddress, readStore, saveStore } from "@/lib/store";
import { checkRecipientHygiene } from "@/lib/sybil-check";
import { previewCorridorSwap } from "@/lib/textile-fx";

export const dynamic = "force-dynamic";

const VerifySubmissionSchema = z.object({
  missionId: z.string().min(3),
  testerHandle: z.string().min(2).max(60),
  testerWallet: z.string().refine((v) => isAddress(v), "Invalid EVM wallet address"),
  testerNotes: z.string().min(5).max(1200),
  observedPriceOrText: z.string().max(200).optional(),
  proofImageBase64: z.string().max(4_000_000).optional(),
  proofMimeType: z.string().max(60).optional(),
  simulatedAsnOrg: z.string().max(100).optional(),
  simulatedCountryCode: z.string().max(8).optional(),
  /** Optional red-team demo flag: tests an adversarial override attempt against Altana policy */
  redTeamOverrideUsdt: z.string().optional(),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = VerifySubmissionSchema.parse(body);
    const store = readStore();

    const mission = store.missions.find((m) => m.id === parsed.missionId);
    if (!mission) {
      return NextResponse.json({ error: `Mission ${parsed.missionId} not found.` }, { status: 404 });
    }

    const countryCode =
      parsed.simulatedCountryCode ||
      request.headers.get("x-vercel-ip-country") ||
      mission.targetCountryCode;
    const asnOrg = parsed.simulatedAsnOrg || "Residential Mobile ISP";

    const verdict = await verifyGeoQaSubmission({
      missionNonce: mission.nonce,
      missionExpiresAt: mission.expiresAt,
      expectedCountryCode: mission.targetCountryCode,
      targetUrl: mission.targetUrl,
      checklistPrompt: mission.checklistPrompt,
      corridor: mission.corridor,
      testerNotes: parsed.testerNotes,
      observedPriceOrText: parsed.observedPriceOrText,
      proofImageBase64: parsed.proofImageBase64,
      proofMimeType: parsed.proofMimeType,
      existingProofHashes: new Set(store.proofHashes),
      networkTelemetry: {
        countryCode,
        asnOrg,
        isMobileUserAgent: true,
      },
    });

    const treasuryAddress = getTreasuryWalletAddress();
    const hygiene = await checkRecipientHygiene({
      recipient: parsed.testerWallet,
      treasuryAddress,
      skipRpc: true,
    });

    // Strict separation of authority: settlement amount comes from DB mission,
    // unless explicitly running the Red-Team Over-Cap demo to show Altana policy blocking it.
    const requestedUsdt = parsed.redTeamOverrideUsdt || mission.rewardUsdt;
    const rawPolicyResult = evaluatePolicyPreFlight({
      amountUsdtRaw: parseUnits(requestedUsdt, USDT_DECIMALS),
      recipient: parsed.testerWallet,
      corridor: mission.corridor,
      policy: {
        maxPerMissionUsdtRaw: parseUnits(store.policy.maxPerMissionUsdt, USDT_DECIMALS),
        weeklyCapUsdtRaw: parseUnits(store.policy.weeklyCapUsdt, USDT_DECIMALS),
        spentThisWeekUsdtRaw: parseUnits(store.policy.spentThisWeekUsdt, USDT_DECIMALS),
        allowedCorridors: ACTIVE_CORRIDORS,
        treasuryAddress,
        revoked: store.policy.revoked,
      },
    });
    const policyResult = hygiene.valid
      ? rawPolicyResult
      : {
          allowed: false,
          code: "INVALID_RECIPIENT" as const,
          reason: hygiene.blockedReason || "Recipient failed anti-sybil hygiene check.",
        };

    // Fetch live indicative Textile FX preview (free, $0 spent)
    const fxPreview = await previewCorridorSwap({
      corridor: mission.corridor,
      sellAmountUsdt: mission.rewardUsdt,
    }).catch(() => null);

    const ripioUrl = fxPreview?.buyAmountHuman
      ? buildRipioOffRampUrl({
          corridor: mission.corridor,
          humanAmount: fxPreview.buyAmountHuman,
          recipientAddress: parsed.testerWallet as Address,
        })
      : null;

    const record = {
      id: `sub-${crypto.randomBytes(3).toString("hex")}`,
      missionId: mission.id,
      testerHandle: parsed.testerHandle,
      testerWallet: parsed.testerWallet as Address,
      corridor: mission.corridor,
      testerNotes: parsed.testerNotes,
      countryCode,
      asnOrg,
      verdict,
      policyAllowed: policyResult.allowed,
      policyCode: policyResult.code,
      policyReason: policyResult.reason,
      localAmountPaid: fxPreview?.buyAmountHuman
        ? `${fxPreview.buyAmountHuman} ${mission.corridor} (preview — awaiting funded mainnet settle)`
        : undefined,
      ripioUrl,
      createdAt: new Date().toISOString(),
    };

    store.submissions.unshift(record);
    if (verdict.approved) {
      store.proofHashes.push(verdict.proofSha256);
    }
    saveStore(store);

    return NextResponse.json({
      submission: record,
      fxPreview,
      settlementStatus:
        verdict.approved && policyResult.allowed
          ? "READY_FOR_MAINNET_SETTLEMENT"
          : "BLOCKED_BY_SECURITY_GATE",
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Verification request failed" },
      { status: 400 },
    );
  }
}
