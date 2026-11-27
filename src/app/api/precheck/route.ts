import { NextResponse } from "next/server";
import { z } from "zod";
import {
  USEBUY_ENDPOINTS,
  probeUsebuyX402Quote,
  runDatacenterBaselineProbe,
} from "@/lib/x402-client";

export const dynamic = "force-dynamic";

const PrecheckSchema = z.object({
  targetUrl: z.string().url(),
  includeX402Quote: z.boolean().optional().default(true),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = PrecheckSchema.parse(body);

    const [baseline, x402Quote] = await Promise.all([
      runDatacenterBaselineProbe(parsed.targetUrl),
      parsed.includeX402Quote
        ? probeUsebuyX402Quote({ endpoint: USEBUY_ENDPOINTS.CHAINSTACK_CELO }).catch(() => null)
        : Promise.resolve(null),
    ]);

    return NextResponse.json({
      baseline,
      x402Quote,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Precheck failed" },
      { status: 400 },
    );
  }
}
