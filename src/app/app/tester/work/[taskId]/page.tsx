import { TesterTaskScreen } from "../../../_client/tester/task";

/** A video opened from Earnings: the same task screen, but it belongs to Earnings and goes back there. */
export default async function TesterVideoPage({ params, searchParams }: {
  params: Promise<{ taskId: string }>;
  searchParams: Promise<{ submission?: string | string[] }>;
}) {
  const [{ taskId }, { submission }] = await Promise.all([params, searchParams]);
  const submissionId = Array.isArray(submission) ? submission[0] : submission;
  return <TesterTaskScreen taskId={taskId} submissionId={submissionId} from="earnings" />;
}
