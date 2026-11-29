import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("scan confirmed Celo deposits", { minutes: 3 }, internal.celoDeposits.scanCron);
export default crons;
