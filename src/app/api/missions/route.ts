import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { CORRIDOR_TOKENS } from "@/lib/celo-config";
import { generateMissionNonce } from "@/lib/fraud-verifier";
import { readStore, saveStore } from "@/lib/store";

export const dynamic = "force-dynamic";

const CreateMissionSchema = z.object({
  title: z.string().min(6).max(120),
  builderName: z.string().min(2).max(80),
  builderHandle: z.string().min(2).max(60),
  targetUrl: z.string().url(),
  corridor: z.enum(["wBRL", "cNGN", "IDRX", "wCOP", "wARS"]),
  checklistPrompt: z.string().min(10).max(500),
  rewardUsdt: z.string().regex(/^\d+(\.\d{1,2})?$/),
  ttlHours: z.number().min(1).max(72).optional(),
});

export async function GET() {
  const store = readStore();
  return NextResponse.json({
    namedUser: store.namedUser,
    policy: store.policy,
    missions: store.missions,
    submissions: store.submissions,
  });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = CreateMissionSchema.parse(body);
    const rewardNum = Number(parsed.rewardUsdt);

    if (rewardNum < 1.0 || rewardNum > 2.0) {
      return NextResponse.json(
        { error: "Mission reward must be between $1.00 (Textile floor) and $2.00 (Altana per-mission cap)." },
        { status: 400 },
      );
    }

    const store = readStore();
    const token = CORRIDOR_TOKENS[parsed.corridor];
    const ttlMs = (parsed.ttlHours ?? 24) * 60 * 60_000;
    const mission = {
      id: `msn-${token.countryCode.toLowerCase()}-${crypto.randomBytes(3).toString("hex")}`,
      title: parsed.title,
      builderName: parsed.builderName,
      builderHandle: parsed.builderHandle,
      targetUrl: parsed.targetUrl,
      targetCountryCode: token.countryCode,
      corridor: parsed.corridor,
      checklistPrompt: parsed.checklistPrompt,
      rewardUsdt: parsed.rewardUsdt,
      nonce: generateMissionNonce(),
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      status: "OPEN" as const,
      createdAt: new Date().toISOString(),
    };

    store.missions.unshift(mission);
    saveStore(store);

    return NextResponse.json({ mission }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Invalid mission payload" },
      { status: 400 },
    );
  }
}
