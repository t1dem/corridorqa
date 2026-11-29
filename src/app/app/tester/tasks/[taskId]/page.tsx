import { TesterTaskScreen } from "../../../_client/tester/task";

export default async function TesterTaskPage({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  return <TesterTaskScreen taskId={taskId} />;
}
