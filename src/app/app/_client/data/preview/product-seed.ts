import type { CheckReport, CountryCode, Earnings, TaskMeta, TesterCard, TesterProfile } from "../product";

/*
 * Preview values for the product contract in ../product.ts, keyed by the ids in ./seed.ts.
 * Everything here is made up, like the rest of the seed: handles, phones, reputations, counts.
 * Timecodes point at real moments in /preview/feira-boa-pix.mp4 and /preview/feira-boa-checkout.mp4.
 */

const meta = (taskId: string, kind: TaskMeta["kind"], estMinutes: TaskMeta["estMinutes"], requirements: TaskMeta["requirements"] = {}): TaskMeta =>
  ({ taskId, kind, estMinutes, requirements });

const taskMeta: Record<string, TaskMeta> = Object.fromEntries([
  meta("demo_task_1", "payment", 5, { paymentMethods: ["Pix"] }),
  meta("demo_task_9", "payment", 5, { paymentMethods: ["Pix"] }),
  meta("demo_task_10", "browse", 2),
  meta("demo_task_11", "payment", 10, { os: "android", paymentMethods: ["Pix"] }),
  meta("demo_task_2", "signup", 5),
  meta("demo_task_3", "browse", 2),
  meta("demo_task_8", "browse", 5),
  meta("demo_task_4", "browse", 5),
  meta("demo_task_12", "browse", 2),
  meta("demo_task_5", "other", 5),
  meta("demo_task_6", "browse", 2),
  meta("demo_task_7", "browse", 2),
  meta("demo_task_21", "payment", 5, { paymentMethods: ["Pix"] }),
  meta("demo_task_22", "browse", 2),
  meta("demo_task_23", "signup", 5, { os: "android" }),
  meta("demo_task_24", "payment", 5, { paymentMethods: ["Mercado Pago"] }),
  meta("demo_task_25", "payment", 2, { os: "ios" }),
  meta("demo_task_26", "payment", 10, { paymentMethods: ["Nubank"] }),
].map((entry) => [entry.taskId, entry]));

const testers: Record<string, TesterCard> = {
  ana: { handle: "ana.sp", level: "trusted", approvalRate: 0.96, videosApproved: 47 },
  rafa: { handle: "rafa.bh", level: "trusted", approvalRate: 0.88, videosApproved: 15 },
  lu: { handle: "lu.campinas", level: "new", approvalRate: 1, videosApproved: 2 },
};

const SAO_PAULO = "America/Sao_Paulo";
const ana = { city: "São Paulo", device: "Samsung Galaxy A54", timeZone: SAO_PAULO };
const rafa = { city: "Belo Horizonte", device: "Motorola Moto G84", timeZone: SAO_PAULO };
const lu = { city: "Campinas", device: "Xiaomi Redmi 13C", timeZone: SAO_PAULO };

const reports: Record<string, CheckReport> = {
  demo_submission_1: {
    submissionId: "demo_submission_1",
    tester: testers.ana,
    recording: ana,
    steps: [
      { step: 0, passed: true, atSec: 3.2 },
      { step: 1, passed: true, atSec: 5.6, note: "CEP 01310-100, delivery R$ 9,90" },
      { step: 2, passed: true, atSec: 10.4, note: "Order #48213, QR code shown" },
      { step: 3, passed: true, atSec: 8.8, note: "A cookie bar covers the bottom of the cart until Aceitar" },
    ],
  },
  demo_submission_9: {
    submissionId: "demo_submission_9",
    tester: testers.lu,
    recording: lu,
    steps: [
      { step: 0, passed: true, atSec: 1.6 },
      { step: 1, passed: true, atSec: 4.8 },
      { step: 2, passed: false, atSec: 7.2, note: "The cookie bar sits over Pagar com Pix until Aceitar is tapped" },
      { step: 3, passed: true, atSec: 10.1 },
    ],
  },
  demo_submission_10: {
    submissionId: "demo_submission_10",
    tester: testers.rafa,
    recording: rafa,
    steps: [
      { step: 0, passed: true, atSec: 3.2 },
      { step: 1, passed: true, atSec: 5.0 },
      { step: 2, passed: true, atSec: 5.4, note: "Desconto Pix − R$ 1,75" },
    ],
  },
  // The agent is still checking this one: facts are known, step results are not.
  demo_submission_11: {
    submissionId: "demo_submission_11",
    tester: testers.ana,
    recording: ana,
    steps: [],
  },
  demo_submission_4: {
    submissionId: "demo_submission_4",
    tester: testers.rafa,
    recording: rafa,
    steps: [
      { step: 0, passed: true, atSec: 3.2 },
      { step: 1, passed: true, atSec: 7.8, note: "Total R$ 43,05" },
      { step: 2, passed: true, atSec: 7.8 },
    ],
  },
  demo_submission_12: {
    submissionId: "demo_submission_12",
    tester: testers.lu,
    recording: lu,
    steps: [
      { step: 0, passed: null, note: "Wi-Fi settings aren’t in the video" },
      { step: 1, passed: true, atSec: 2.0 },
      { step: 2, passed: true, atSec: 2.4, note: "About a second" },
    ],
  },
  demo_submission_7: {
    submissionId: "demo_submission_7",
    tester: testers.ana,
    recording: ana,
    steps: [
      { step: 0, passed: true, atSec: 0.8 },
      { step: 1, passed: true, atSec: 2.4 },
    ],
  },
};

/** The preview user as a tester: a new tester in São Paulo, one approval away from Trusted. */
const testerProfile: TesterProfile = {
  os: "android",
  deviceModel: "Samsung Galaxy A15",
  carrier: "Vivo",
  paymentMethods: ["Pix", "Nubank"],
  languages: ["Portuguese", "English"],
  telegramLinked: false,
  reputation: { videosSent: 3, videosApproved: 2, approvalRate: 0.67, totalEarnedUsd: 2.2, level: "new" },
};

const earnings: Earnings = { corridor: "wBRL", weekUsd: 2.2, allTimeUsd: 2.2, pendingUsd: 0 };

const testersByCountry: Record<CountryCode, number> = { BR: 42, NG: 27, ID: 19, CO: 11, AR: 6 };

export const PREVIEW_PRODUCT = {
  taskMeta,
  reports,
  testerProfile,
  earnings,
  testersByCountry,
  /** What the sample client has sent to the platform wallet in total. */
  depositedUsd: 25,
};
