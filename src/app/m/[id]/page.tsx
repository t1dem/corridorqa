import type { Metadata } from "next";
import { TesterMission } from "@/components/TesterMission";

export const metadata: Metadata = {
  title: "CorridorQA · Your check",
};

export default async function MissionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TesterMission id={id} />;
}
