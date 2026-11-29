import { TesterTaskScreen } from "../../../_client/tester/task";

/** A video opened from Earnings: the same task screen, but it belongs to Earnings and goes back there. */
export default async function TesterVideoPage({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  return <TesterTaskScreen taskId={taskId} from="earnings" />;
}
