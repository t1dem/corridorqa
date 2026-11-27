import type { Metadata } from "next";
import WorkspaceShell from "@/components/WorkspaceShell";

export const metadata: Metadata = {
  title: "CorridorQA · Workspace",
};

export default function AppPage() {
  return <WorkspaceShell mode="live" />;
}
