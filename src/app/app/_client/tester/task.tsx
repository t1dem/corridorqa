"use client";

import Link from "next/link";
import { useTesterBackend } from "../data/tester-backend";
import { TesterFlow } from "./flow/flow";
import { Loading, s } from "../ui/ui";

export function TesterTaskScreen({ taskId }: { taskId: string }) {
  const backend = useTesterBackend();
  const task = backend.useTaskById(taskId);

  if (task === undefined) return <Loading />;
  if (task === null) {
    return (
      <div className={s.emptyState}>
        <h1>Task not found</h1>
        <p>It may have been taken down, or it’s only open to people with a direct link.</p>
        <Link href="/app/tester" className={s.btn}>Back to tasks</Link>
      </div>
    );
  }
  return (
    <>
      <div className={s.pageBar}>
        <Link href="/app/tester" className={s.crumbLink}><span aria-hidden>←</span>Tasks</Link>
      </div>
      <TesterFlow task={task} access={{ kind: "task" }} />
    </>
  );
}
