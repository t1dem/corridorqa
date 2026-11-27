import type { Metadata } from "next";
import { SiteNav } from "@/components/SiteNav";
import { TryRunner } from "@/components/TryRunner";

export const metadata: Metadata = {
  title: "Try to trick CorridorQA",
};

export default function TryPage() {
  return (
    <div className="public">
      <SiteNav minimal />
      <main className="narrow try">
        <h1>Try to trick CorridorQA yourself</h1>
        <p className="lede">
          Pick a scenario. CorridorQA runs its real verification pipeline and the Altana spend-cap check live. No wallet or account needed.
        </p>
        <TryRunner />
      </main>
    </div>
  );
}
