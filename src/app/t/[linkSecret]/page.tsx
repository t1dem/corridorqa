import type { Metadata } from "next";
import { AppProviders } from "@/components/providers/AppProviders";
import { LinkTaskScreen } from "../../app/_client/tester/link-task";

export const metadata: Metadata = {
  title: "CorridorQA · Task for testers",
  description: "Record your phone screen for a short QA task and get paid in local currency.",
  robots: { index: false },
};

export default async function TesterLinkPage({ params }: { params: Promise<{ linkSecret: string }> }) {
  const { linkSecret } = await params;
  return <AppProviders><LinkTaskScreen linkSecret={linkSecret} /></AppProviders>;
}
