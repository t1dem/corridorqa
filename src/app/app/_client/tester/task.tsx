"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTesterBackend } from "../data/tester-backend";
import { BackLink, buttonClass } from "../ui/ui";
import { FlowSkeleton, TesterFlow } from "./flow/flow";
import css from "./flow/flow.module.css";

export function TesterTaskScreen({ taskId, submissionId, from }: { taskId: string; submissionId?: string; from?: "earnings" }) {
  const router = useRouter();
  const back = from === "earnings"
    ? <BackLink href="/app/tester/work">Earnings</BackLink>
    : <BackLink href="/app/tester">Tasks</BackLink>;
  const backend = useTesterBackend();
  const task = backend.useTaskById(taskId, submissionId);

  if (task === undefined) return <FlowSkeleton back={back} />;
  if (task === null) {
    return (
      <div className={css.flow}>
        {back}
        <div className={css.missing}>
          <h1 className={css.stepTitle}>This task isn’t here</h1>
          <p>It may have been taken down, or it’s only open to people with a direct link.</p>
          <Link href="/app/tester" className={buttonClass("primary", "large", css.primary)}>Find tasks</Link>
        </div>
      </div>
    );
  }
  return <TesterFlow task={task} access={{ kind: "task" }} back={back} onClaimed={submissionId ? () => {
    // A successful retry should follow the latest submission while keeping the Earnings back link.
    router.replace(`/app/tester/work/${encodeURIComponent(taskId)}`);
  } : undefined} />;
}
