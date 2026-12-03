import { TaskDetailScreen } from "../../_client/client/task-detail";

export default async function TaskPage({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  return <TaskDetailScreen taskId={taskId} />;
}
