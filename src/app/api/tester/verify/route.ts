import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { NextResponse } from "next/server";
import { isAddress, zeroAddress, type Address } from "viem";
import { z } from "zod";
import { buildRipioOffRampUrl } from "@/lib/celo-config";
import { hashProofBytes, screenVerificationText, verifyGeoQaSubmission } from "@/lib/fraud-verifier";
import { getTreasuryWalletAddress } from "@/lib/mainnet-ledger";
import { readCloudflareCf, readNetworkTelemetry } from "@/lib/network-telemetry";
import { checkRecipientHygiene } from "@/lib/sybil-check";
import {
  getVerifiedSubmissionFields, MAX_VIDEO_BYTES, MAX_VIDEO_DURATION_SEC, MIN_VIDEO_DURATION_SEC, signTesterVerification,
  TESTER_VERIFICATION_HEADER, VIDEO_MIME_TYPES,
} from "@/lib/tester-verification";
import { previewCorridorSwap } from "@/lib/textile-fx";
import { signVerificationRelease } from "@/lib/verification-release";
import { api } from "../../../../../convex/_generated/api";

export const runtime = "nodejs";

const MAX_MULTIPART_BYTES = MAX_VIDEO_BYTES + 64 * 1024;
const VIDEO_SIZE_ERROR = `Video must be at most ${Math.round(MAX_VIDEO_BYTES / 1024 / 1024)} MB.`;
const verificationFields = z.object({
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

function resolveClaim(client: ConvexHttpClient, fields: VerificationFields) {
  return client.mutation(api.tester.reserveVerification, {
    missionNonce: fields.missionNonce,
    claimId: fields.claimId,
    claimAccessToken: fields.claimAccessToken,
  });
}

async function readVideo(video: File, fields: VerificationFields) {
  const bytes = Buffer.from(await video.arrayBuffer());
  return {
    bytes,
    verifierInput: {
      testerNotes: fields.testerNotes,
      proofVideoBytes: bytes,
      proofVideoMimeType: video.type,
      proofVideoDurationSec: fields.videoDurationSec,
    },
  };
}

export async function POST(request: Request) {
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return json({ error: "Send the video as multipart/form-data." }, 415);
  }
  if (Number(request.headers.get("content-length")) > MAX_MULTIPART_BYTES) {
    return json({ error: VIDEO_SIZE_ERROR }, 413);
  }

  let form: FormData;
  try {
    form = await readMultipart(request);
  } catch (error) {
    if (error instanceof MultipartLimitError) return json({ error: VIDEO_SIZE_ERROR }, 413);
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
    return json({ error: VIDEO_SIZE_ERROR }, 413);
  }
  if (!VIDEO_MIME_TYPES.has(video.type)) {
    return json({ error: "Use an MP4, WebM, or QuickTime video." }, 415);
  }

  const fields = parsed.data;
  const secret = process.env.TESTER_VERIFICATION_SECRET?.trim();
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
  if (!secret || !convexUrl) return json({ error: "Server video verification is unavailable." }, 503);
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token && !fields.claimAccessToken) return json({ error: "Sign in or use your claim access token." }, 401);

  const testerWallet = fields.testerWallet;
  const hygiene = await checkRecipientHygiene({
    recipient: testerWallet, treasuryAddress: getTreasuryWalletAddress(), skipRpc: true,
  });
  if (!hygiene.valid) return json({ error: hygiene.blockedReason ?? "Payout address is unavailable.", hygiene }, 422);

  const client = new ConvexHttpClient(convexUrl, { auth: token, logger: false });
  let reserved: Awaited<ReturnType<typeof resolveClaim>>;
  try {
    reserved = await resolveClaim(client, fields);
  } catch (error) {
    if (error instanceof ConvexError) {
      const code = typeof error.data === "object" && error.data && "code" in error.data ? error.data.code : null;
      if (code === "evidence_limit") return json({ error: "Verification limit reached. Try again later." }, 429);
      return json({ error: "This claim is unavailable for verification." }, 403);
    }
    return json({ error: "Server video verification is unavailable." }, 503);
  }
  const { attempt, ...claim } = reserved;
  // Our own failure before a verdict should not cost the tester one of their attempts.
  const unavailable = async () => {
    try {
      await client.mutation(api.tester.releaseVerification, {
        claimId: claim.claimId,
        attempt,
        signature: await signVerificationRelease(secret, claim.claimId, attempt),
      });
    } catch {
      // The attempt stays spent; the tester still has the others.
    }
    return json({ error: "Server video verification is unavailable." }, 503);
  };

  const { bytes, verifierInput } = await readVideo(video, fields);
  // An exact-byte replay is rejected before the model call: the verifier's duplicate check is a hard
  // deterministic failure, so it never reaches vision. Convex re-checks at submit time regardless.
  const videoSha256 = hashProofBytes(bytes);
  const existingProofHashes = new Set<string>();
  try {
    if (await client.query(api.submissions.isAcceptedEvidenceHash, {
      claimId: claim.claimId,
      claimAccessToken: fields.claimAccessToken,
      videoSha256,
    })) existingProofHashes.add(videoSha256);
  } catch {
    return unavailable();
  }
  const { countryCode: country, supportedCountry: countryCode, asnOrg, city, timeZone, device } =
    readNetworkTelemetry(request.headers, readCloudflareCf(request));
  const recordingDevice = claim.testerDeviceModel ?? device;

  const textScreen = screenVerificationText({
    missionNonce: claim.missionNonce,
    targetUrl: claim.targetUrl,
    checklistPrompt: claim.checklistPrompt,
    testerNotes: verifierInput.testerNotes,
  });
  const quotePromise = textScreen.unsafe
    ? Promise.resolve(null)
    : previewCorridorSwap({ corridor: claim.corridor, sellAmountUsdt: String(claim.rewardUsdt) }).catch(() => null);
  let verdict: Awaited<ReturnType<typeof verifyGeoQaSubmission>>;
  let quote: Awaited<typeof quotePromise>;
  try {
    [verdict, quote] = await Promise.all([
      verifyGeoQaSubmission({
        ...claim,
        missionExpiresAt: new Date(claim.missionExpiresAt).toISOString(),
        ...verifierInput,
        existingProofHashes,
        networkTelemetry: { countryCode: country, asnOrg },
        recordingFacts: city || timeZone || recordingDevice ? { city, timeZone, device: recordingDevice } : undefined,
      }),
      quotePromise,
    ]);
  } catch {
    return unavailable();
  }
  if (claim.missionExpiresAt <= Date.now()) return json({ error: "This claim expired during verification." }, 409);
  const fxPreview = quote && (quote.status === "no_quote" || [quote.buyAmountHuman, quote.effectiveRate].every((value) =>
    Number.isFinite(Number(value)) && Number(value) > 0,
  )) ? quote : null;
  const ripioUrl = fxPreview?.buyAmountHuman
    ? buildRipioOffRampUrl({ corridor: claim.corridor, humanAmount: fxPreview.buyAmountHuman, recipientAddress: testerWallet })
    : null;
  const metadata = {
    videoSha256: verdict.proofSha256,
    videoSizeBytes: bytes.length,
    videoMimeType: video.type,
  };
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
