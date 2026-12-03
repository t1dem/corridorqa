"use client";

import { IconCheck } from "@/components/icons";
import { useAuth } from "@/components/providers/AppProviders";
import { LEVELS, TRUSTED_AFTER, taskMismatch } from "@/lib/tester-product";
import { hostOf, marketFor, timeLeft } from "../../data/format";
import { useCorridorRates } from "../../data/live-data";
import { formatLocal, formatUsd } from "../../data/money";
import { useShellNetwork } from "../../data/pending";
import { osLabel, useTesterProfile } from "../../data/product";
import { useTesterBackend, type ClaimResult, type TesterTask } from "../../data/tester-backend";
import { buttonClass, cx, useAction } from "../../ui/ui";
import css from "./flow.module.css";
import { unavailableReason } from "./flow";
import { stepsOf, type TaskAccess } from "./shared";

function useClaimGate(task: TesterTask, access: TaskAccess) {
  const backend = useTesterBackend();
  const auth = useAuth();
  const network = useShellNetwork();
  const profile = useTesterProfile();
  const guest = access.kind === "link" && backend.mode === "live" && !auth.firebaseUser;
  if (guest) return { guest, network, profile, ready: true, reason: undefined };
  if (network === undefined || profile === undefined) return { guest, network, profile, ready: false, reason: undefined };
  const reason = taskMismatch(
    task,
    profile ?? undefined,
    profile?.reputation.level ?? "new",
    network.status === "ok" ? network.countryCode : null,
  );
  return { guest, network, profile, ready: true, reason };
}

/** Step 1: what it pays, what to do, what you need. One button: take it. */
export function ReviewStep({ task, now, access, onClaimed, timedOut }: {
  task: TesterTask;
  now: number;
  access: TaskAccess;
  onClaimed?(result: ClaimResult): void;
  timedOut: boolean;
}) {
  const { rates } = useCorridorRates();
  const gate = useClaimGate(task, access);
  const reason = unavailableReason(task, now);
  const open = (task.status === "open" || task.status === "claimed") && task.expiresAt > now;
  const facts = [
    `${task.estMinutes} min`,
    hostOf(task.targetUrl),
    open ? `${timeLeft(task.expiresAt, now)} left` : null,
  ].filter(Boolean);

  return (
    <div className={css.screen}>
      {timedOut ? (
        <p className={css.alert} role="alert">
          Your 20 minutes ran out. The task is open again.
        </p>
      ) : null}

      <header className={css.head}>
        <div className={css.pay}>
          <span className={css.payLocal}>{formatLocal(task.corridor, task.rewardUsdt * rates[task.corridor])}</span>
          <span className={css.paySub}>{formatUsd(task.rewardUsdt)}</span>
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
        <Needs task={task} gate={gate} />
      </section>

      <div className={cx(css.action, css.sticky)}>
        {reason ? (
          <p className={css.unavailable} role="status">{reason}</p>
        ) : gate.reason ? null : (
          <ClaimButton task={task} access={access} onClaimed={onClaimed} label="Take task" disabled={!gate.ready} />
        )}
        <p className={css.rule}>
          20 minutes to record.{" "}
          {task.payoutMode === "auto" ? "Paid automatically." : "Paid when the client approves."}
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
function Needs({ task, gate }: { task: TesterTask; gate: ReturnType<typeof useClaimGate> }) {
  const { network, profile, guest } = gate;
  const required = task.requirements;
  const country = marketFor(task.corridor).country;
  const networkMiss = network?.status === "vpn"
    ? "Your connection goes through a VPN right now"
    : network?.status === "unknown" || !network?.countryCode
      ? "We could not confirm your network country."
      : `You’re not on a ${country} network right now`;

  const rows: { text: string; met?: boolean; miss?: string }[] = [
    {
      text: `A phone on a ${country} network, no VPN`,
      met: guest
        ? undefined
        : network?.status === "ok" && network.countryCode
          ? network.countryCode === task.targetCountryCode
          : network ? false : undefined,
      miss: networkMiss,
    },
  ];
  if (required?.os) {
    rows.push({
      text: `An ${osLabel(required.os)}`,
      met: profile ? profile.os === required.os : !guest && profile === null ? false : undefined,
      miss: profile ? `Your profile says ${osLabel(profile.os)}` : "Add it to your tester profile",
    });
  }
  for (const method of required?.paymentMethods ?? []) {
    rows.push({
      text: `A ${method} account to pay with`,
      met: profile ? profile.paymentMethods.includes(method) : !guest && profile === null ? false : undefined,
      miss: profile ? `${method} isn’t in your payment methods` : "Add it to your tester profile",
    });
  }
  if (task.rewardUsdt > LEVELS.new.maxRewardUsd) {
    rows.push({
      text: "A trusted tester level",
      met: profile ? profile.reputation.level === "trusted" : !guest && profile === null ? false : undefined,
      miss: `Unlocks after ${TRUSTED_AFTER} approved videos`,
    });
  }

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

export function ClaimButton({ task, access, onClaimed, label, disabled }: {
  task: TesterTask;
  access: TaskAccess;
  onClaimed?(result: ClaimResult): void;
  label: string;
  disabled?: boolean;
}) {
  const backend = useTesterBackend();
  const action = useAction();
  return (
    <>
      <button type="button" className={buttonClass("primary", "large", css.primary)} disabled={disabled || action.pending}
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
