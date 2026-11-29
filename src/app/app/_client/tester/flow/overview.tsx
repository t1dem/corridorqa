"use client";

import { IconCheck } from "@/components/icons";
import { hostOf, marketFor, timeLeft } from "../../data/format";
import { useCorridorRates } from "../../data/live-data";
import { formatLocal, formatUsd } from "../../data/money";
import { useShellNetwork } from "../../data/pending";
import { osLabel, useTaskMetas, useTesterProfile } from "../../data/product";
import { useTesterBackend, type ClaimResult, type TesterTask } from "../../data/tester-backend";
import { buttonClass, cx, useAction } from "../../ui/ui";
import { KIND_LABEL } from "../task-card";
import css from "./flow.module.css";
import { unavailableReason } from "./flow";
import { stepsOf, type TaskAccess } from "./shared";

/** Step 1: what it pays, what to do, what you need. One button: take it. */
export function ReviewStep({ task, now, access, onClaimed, timedOut }: {
  task: TesterTask;
  now: number;
  access: TaskAccess;
  onClaimed?(result: ClaimResult): void;
  timedOut: boolean;
}) {
  const { rates } = useCorridorRates();
  const meta = useTaskMetas()?.[task._id];
  const reason = unavailableReason(task, now);
  const open = (task.status === "open" || task.status === "claimed") && task.expiresAt > now;
  const facts = [
    meta ? `${meta.estMinutes} min` : null,
    meta ? KIND_LABEL[meta.kind] : null,
    hostOf(task.targetUrl),
    open ? `${timeLeft(task.expiresAt, now)} left` : null,
  ].filter(Boolean);

  return (
    <div className={css.screen}>
      {timedOut ? (
        <p className={css.alert} role="alert">
          Your 20 minutes ran out before a video was sent, so the task went back on the board.
        </p>
      ) : null}

      <header className={css.head}>
        <div className={css.pay}>
          <span className={css.payLocal}>{formatLocal(task.corridor, task.rewardUsdt * rates[task.corridor])}</span>
          <span className={css.paySub}>{formatUsd(task.rewardUsdt)} · {task.corridor}</span>
        </div>
        <h1 className={css.title}>{task.title}</h1>
        <p className={css.facts}>{facts.join(" · ")}</p>
      </header>

      <section className={css.block}>
        <h2 className={css.blockTitle}>What to do</h2>
        <Steps task={task} />
      </section>

      <section className={css.block}>
        <h2 className={css.blockTitle}>You need</h2>
        <Needs task={task} />
      </section>

      <div className={cx(css.action, css.sticky)}>
        {reason ? (
          <p className={css.unavailable} role="status">{reason}</p>
        ) : (
          <ClaimButton task={task} access={access} onClaimed={onClaimed} label="Take task" />
        )}
        <p className={css.rule}>
          You get 20 minutes and a one-time code.{" "}
          {task.payoutMode === "auto" ? "A clean video is paid on its own." : "You’re paid once the client approves."}
        </p>
      </div>
    </div>
  );
}

export function Steps({ task }: { task: TesterTask }) {
  return (
    <ol className={css.steps}>
      {stepsOf(task).map((line, index) => <li key={index}>{line}</li>)}
    </ol>
  );
}

/**
 * The task's requirements against what we know about this tester. Met ones get a tick; an unmet one says why
 * in amber. Unknown (a guest on a link, or live before tester profiles exist) shows the plain requirement.
 */
function Needs({ task }: { task: TesterTask }) {
  const network = useShellNetwork();
  const profile = useTesterProfile();
  const required = useTaskMetas()?.[task._id]?.requirements;
  const country = marketFor(task.corridor).country;

  const rows: { text: string; met?: boolean; miss?: string }[] = [
    {
      text: `A phone on a ${country} network, no VPN`,
      met: network?.status === "ok" && network.countryCode ? network.countryCode === task.targetCountryCode : undefined,
      miss: network?.status === "vpn" ? "Your connection goes through a VPN right now" : `You’re not on a ${country} network right now`,
    },
  ];
  if (required?.os) {
    rows.push({ text: `An ${osLabel(required.os)}`, met: profile ? profile.os === required.os : undefined, miss: `Your profile says ${profile ? osLabel(profile.os) : ""}` });
  }
  for (const method of required?.paymentMethods ?? []) {
    rows.push({ text: `A ${method} account to pay with`, met: profile ? profile.paymentMethods.includes(method) : undefined, miss: `${method} isn’t in your payment methods` });
  }
  rows.push({ text: "A screen recording, 3 to 60 seconds" });

  return (
    <ul className={css.needs}>
      {rows.map((row) => (
        <li key={row.text} className={cx(row.met === false && css.needMiss)}>
          <span className={cx(css.needMark, row.met && css.needMet)} aria-hidden>
            {row.met ? <IconCheck size={14} strokeWidth={2.4} /> : null}
          </span>
          <span>
            {row.text}
            {row.met === false ? <span className={css.needWhy}>{row.miss}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ClaimButton({ task, access, onClaimed, label }: {
  task: TesterTask;
  access: TaskAccess;
  onClaimed?(result: ClaimResult): void;
  label: string;
}) {
  const backend = useTesterBackend();
  const action = useAction();
  return (
    <>
      <button type="button" className={buttonClass("primary", "large", css.primary)} disabled={action.pending}
        onClick={() => void action.run(async () => {
          const result = await backend.claimTask(access.kind === "link"
            ? { linkSecret: access.linkSecret }
            : { taskId: task._id });
          onClaimed?.(result);
        })}>
        {action.pending ? "Taking it…" : label}
      </button>
      {action.error ? <p className={css.error} role="alert">{action.error}</p> : null}
    </>
  );
}
