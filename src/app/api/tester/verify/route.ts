import { createHash } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { NextResponse } from "next/server";
import { isAddress, zeroAddress, type Address } from "viem";
import { z } from "zod";
import { buildRipioOffRampUrl } from "@/lib/celo-config";
import { verifyGeoQaSubmission } from "@/lib/fraud-verifier";
import { getTreasuryWalletAddress } from "@/lib/mainnet-ledger";
import { countryCodeSchema, readCloudflareCf, readNetworkTelemetry } from "@/lib/network-telemetry";
import { checkRecipientHygiene } from "@/lib/sybil-check";
import {
  getVerifiedSubmissionFields, MAX_VIDEO_BYTES, MAX_VIDEO_DURATION_SEC, MIN_VIDEO_DURATION_SEC, signTesterVerification,
  TESTER_VERIFICATION_HEADER, VIDEO_MIME_TYPES,
} from "@/lib/tester-verification";
import { previewCorridorSwap } from "@/lib/textile-fx";
import { api } from "../../../../../convex/_generated/api";

export const runtime = "nodejs";

const MAX_MULTIPART_BYTES = MAX_VIDEO_BYTES + 64 * 1024;
const verificationFields = z.object({
  mode: z.literal("preview").optional(),
  missionNonce: z.string().trim().regex(/^CQ-[A-Z0-9]{4}-[A-Z0-9]{4}$/),
  claimId: z.string().min(1).max(64).optional(),
  claimAccessToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  testerWallet: z.string().trim().refine(
    (value): value is Address => isAddress(value) && value.toLowerCase() !== zeroAddress,
    "Enter a valid EVM address.",
  ),
  testerNotes: z.string().trim().min(5).max(16_384),
  videoDurationSec: z.string().trim().min(1)
    .pipe(z.coerce.number().finite().min(MIN_VIDEO_DURATION_SEC).max(MAX_VIDEO_DURATION_SEC)).optional(),
});
const previewFields = z.object({
  missionExpiresAt: z.string().datetime({ offset: true }),
  expectedCountryCode: countryCodeSchema,
  targetUrl: z.string().url().max(2_048).refine((value) => value.startsWith("https://")),
  checklistPrompt: z.string().trim().min(1).max(4_096),
  corridor: z.enum(["wBRL", "cNGN", "IDRX", "wCOP", "wARS"]),
  rewardUsdt: z.coerce.number().finite().min(1).max(2),
});
type VerificationFields = z.infer<typeof verificationFields>;

class MultipartLimitError extends Error {}

function readMultipart(request: Request) {
  let totalBytes = 0;
  const boundedBody = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_MULTIPART_BYTES) throw new MultipartLimitError();
      controller.enqueue(chunk);
    },
  }));
  return new Response(boundedBody, { headers: request.headers }).formData();
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function resolveClaim(convexUrl: string, fields: VerificationFields, token?: string) {
  const client = new ConvexHttpClient(convexUrl, { auth: token, logger: false });
  return client.mutation(api.tester.reserveVerification, {
    missionNonce: fields.missionNonce,
    claimId: fields.claimId,
    claimAccessToken: fields.claimAccessToken,
  });
}

async function readVideo(video: File, fields: VerificationFields) {
  const bytes = Buffer.from(await video.arrayBuffer());
  return {
    metadata: {
      videoSha256: createHash("sha256").update(bytes).digest("hex"),
      videoSizeBytes: bytes.length,
      videoMimeType: video.type,
    },
    verifierInput: {
      testerNotes: fields.testerNotes,
      proofVideoBase64: bytes.toString("base64"),
      proofVideoMimeType: video.type,
      proofVideoDurationSec: fields.videoDurationSec,
      existingProofHashes: new Set<string>(),
    },
  };
}

export async function POST(request: Request) {
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return json({ error: "Send the video as multipart/form-data." }, 415);
  }
  if (Number(request.headers.get("content-length")) > MAX_MULTIPART_BYTES) {
    return json({ error: "Video must be at most 25 MB." }, 413);
  }

  let form: FormData;
  try {
    form = await readMultipart(request);
  } catch (error) {
    if (error instanceof MultipartLimitError) return json({ error: "Video must be at most 25 MB." }, 413);
    return json({ error: "Invalid multipart form." }, 400);
  }
  const parsed = verificationFields.safeParse(Object.fromEntries(form));
  if (!parsed.success) {
    return json({ error: "Invalid verification fields.", issues: parsed.error.flatten().fieldErrors }, 400);
  }
  const video = form.get("video");
  if (!video || typeof video === "string" || !video.size) {
    return json({ error: "A video file is required." }, 400);
  }
  if (video.size > MAX_VIDEO_BYTES) {
    return json({ error: "Video must be at most 25 MB." }, 413);
  }
  if (!VIDEO_MIME_TYPES.has(video.type)) {
    return json({ error: "Use an MP4, WebM, or QuickTime video." }, 415);
  }

  const fields = parsed.data;
  const testerWallet = fields.testerWallet;
  const hygiene = await checkRecipientHygiene({
    recipient: testerWallet, treasuryAddress: getTreasuryWalletAddress(), skipRpc: true,
  });
  if (!hygiene.valid) return json({ error: hygiene.blockedReason ?? "Payout address is unavailable.", hygiene }, 422);

  if (fields.mode === "preview") {
    const preview = previewFields.safeParse(Object.fromEntries(form));
    if (!preview.success) return json({ error: "Invalid preview mission." }, 400);
    const { metadata, verifierInput } = await readVideo(video, fields);
    const verdict = await verifyGeoQaSubmission({
      ...preview.data,
      ...verifierInput,
      missionNonce: fields.missionNonce,
      networkTelemetry: { countryCode: null, asnOrg: null },
    }, { skipVision: true });
    return json({
      ...metadata, verdict, hygiene,
      countryCode: null, asnOrg: null, fxPreview: null, ripioUrl: null,
    });
  }

  const secret = process.env.TESTER_VERIFICATION_SECRET?.trim();
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
  if (!secret || !convexUrl) return json({ error: "Server video verification is unavailable." }, 503);
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token && !fields.claimAccessToken) return json({ error: "Sign in or use your claim access token." }, 401);

  let claim: Awaited<ReturnType<typeof resolveClaim>>;
  try {
    claim = await resolveClaim(convexUrl, fields, token);
  } catch (error) {
    if (error instanceof ConvexError) {
      const code = typeof error.data === "object" && error.data && "code" in error.data ? error.data.code : null;
      if (code === "evidence_limit") return json({ error: "Verification limit reached. Try again later." }, 429);
      return json({ error: "This claim is unavailable for verification." }, 403);
    }
    return json({ error: "Server video verification is unavailable." }, 503);
  }

  const { metadata, verifierInput } = await readVideo(video, fields);
  const { countryCode: country, supportedCountry: countryCode, asnOrg, city, timeZone, device } =
    readNetworkTelemetry(request.headers, readCloudflareCf(request));
  const recordingDevice = claim.testerDeviceModel ?? device;

  const [verdict, quote] = await Promise.all([
    verifyGeoQaSubmission({
      ...claim,
      missionExpiresAt: new Date(claim.missionExpiresAt).toISOString(),
      ...verifierInput,
      networkTelemetry: { countryCode: country, asnOrg },
      recordingFacts: city || timeZone || recordingDevice ? { city, timeZone, device: recordingDevice } : undefined,
    }),
    previewCorridorSwap({ corridor: claim.corridor, sellAmountUsdt: String(claim.rewardUsdt) }).catch(() => null),
  ]);
  if (claim.missionExpiresAt <= Date.now()) return json({ error: "This claim expired during verification." }, 409);
  const fxPreview = quote && (quote.status === "no_quote" || [quote.buyAmountHuman, quote.effectiveRate].every((value) =>
    Number.isFinite(Number(value)) && Number(value) > 0,
  )) ? quote : null;
  const ripioUrl = fxPreview?.buyAmountHuman
    ? buildRipioOffRampUrl({ corridor: claim.corridor, humanAmount: fxPreview.buyAmountHuman, recipientAddress: testerWallet })
    : null;
  const response = json({
    ...metadata, countryCode, asnOrg, verdict, hygiene, fxPreview, ripioUrl,
  });
  const verificationToken = await signTesterVerification(secret, {
    ...claim,
    testerWallet,
    testerNotes: fields.testerNotes,
    videoDurationSec: fields.videoDurationSec,
    ...metadata,
    countryCode: countryCode ?? undefined,
    asnOrg: asnOrg ?? undefined,
    ...getVerifiedSubmissionFields(verdict, fxPreview, ripioUrl),
  });
  response.headers.set(TESTER_VERIFICATION_HEADER, verificationToken);
  return response;
}
