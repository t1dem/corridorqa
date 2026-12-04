import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("scan confirmed Celo deposits", { minutes: 3 }, internal.celoDeposits.scanCron);
crons.interval("watch the payout wallet float and approvals", { minutes: 10 }, internal.payoutWatch.check);
export default crons;
