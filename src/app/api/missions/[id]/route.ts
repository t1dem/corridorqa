import { NextResponse } from "next/server";
import { CORRIDOR_TOKENS } from "@/lib/celo-config";
import { readStore } from "@/lib/store";
import { previewCorridorSwap } from "@/lib/textile-fx";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const store = readStore();
  const mission = store.missions.find((m) => m.id === id);

  if (!mission) {
    return NextResponse.json({ error: `Mission ${id} not found` }, { status: 404 });
  }

  const fxPreview = await previewCorridorSwap({
    corridor: mission.corridor,
    sellAmountUsdt: mission.rewardUsdt,
  }).catch(() => null);

  return NextResponse.json({
    mission,
    corridorMeta: CORRIDOR_TOKENS[mission.corridor],
    fxPreview,
  });
}
