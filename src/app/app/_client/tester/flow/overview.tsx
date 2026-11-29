"use client";

import { localAmount, timeLeft, usd } from "../../data/format";
import { useCorridorRates, useTreasury } from "../../data/live-data";
import { useTesterBackend, type ClaimResult, type TesterTask } from "../../data/tester-backend";
import { cx, s, useAction } from "../../ui/ui";
import css from "./flow.module.css";
import { unavailableReason } from "./flow";
import { IconRecord, type TaskAccess } from "./shared";

export function RewardCard({ task, now }: { task: TesterTask; now: number }) {
  const { rates, live } = useCorridorRates();
  const treasury = useTreasury();
  const amount = task.payout?.localAmount ?? task.rewardUsdt * rates[task.corridor];

  return (
    <section className={cx(s.card, s.cardPad, css.rewardCard)}>
      <div className={s.summaryLabel}>You get</div>
      <div className={s.summaryPay}>≈ {localAmount(task.corridor, amount)}</div>
      <p className={cx(s.muted, s.small)}>
        {usd(task.rewardUsdt)} USD₮, {live ? "at the live Textile rate" : "at an indicative rate"}
      </p>
      <ul className={s.summaryList}>
        <li>
          <span>Payment</span>
          <span>{task.payoutMode === "auto" ? "Automatic on a clean video" : "After the client’s review"}</span>
        </li>
        <li>
          <span>Client budget</span>
          <BudgetStatus treasury={treasury} reward={task.rewardUsdt} />
        </li>
        {(task.status === "open" || task.status === "claimed") && task.expiresAt > now ? (
          <li><span>Open for</span><span>{timeLeft(task.expiresAt, now)}</span></li>
        ) : null}
      </ul>
    </section>
  );
}

function BudgetStatus({ treasury, reward }: { treasury: ReturnType<typeof useTreasury>; reward: number }) {
  if (treasury.status === "loading") return <span className={s.tone_muted}>Checking…</span>;
  if (treasury.status === "error") return <span className={s.tone_muted}>Unavailable</span>;
  const balance = Number(treasury.treasury.usdtBalance);
  return balance >= reward
    ? <span className={s.tone_ok} title="Altana smart wallet on Celo">{balance.toFixed(2)} USD₮ ready</span>
    : <span className={s.tone_attention} title="Altana smart wallet on Celo">Low: {balance.toFixed(2)} USD₮</span>;
}

export function ChecklistCard({ task }: { task: TesterTask }) {
  return (
    <section className={cx(s.card, s.cardPad, s.stack)} style={{ gap: 14 }}>
      <h2 className={s.h2}>What to check</h2>
      <ul className={s.checklist}>
        {task.checklistPrompt.split("\n").map((line) => line.trim()).filter(Boolean).map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
      <div className={s.notice}>
        <IconRecord />
        <span><strong>Screen recording required.</strong> Screenshots alone are not accepted.</span>
      </div>
    </section>
  );
}

export function OverviewCard({ task, now, access, onClaimed, timedOut }: {
  task: TesterTask;
  now: number;
  access: TaskAccess;
  onClaimed?(result: ClaimResult): void;
  timedOut: boolean;
}) {
  const reason = unavailableReason(task, now);
  return (
    <section className={cx(s.card, s.cardPad, s.stack)}>
      {timedOut ? (
        <div className={s.formError} role="alert">
          Your 20 minutes ran out before a video was sent, so the task went back on the board.
        </div>
      ) : null}
      <div>
        <h2 className={s.h2}>How it works</h2>
        <ol className={css.howList}>
          <li>Claim the task. You get 20 minutes and a one-time code.</li>
          <li>Start a screen recording on your phone.</li>
          <li>Open the site, type the code on screen, and go through the checklist.</li>
          <li>Upload the video (3–60 seconds, up to 25 MB). The agent checks it and you get paid.</li>
        </ol>
      </div>
      {reason ? (
        <div className={s.notice} role="status"><span><strong>Not available.</strong> {reason}</span></div>
      ) : (
        <ClaimButton task={task} access={access} onClaimed={onClaimed} label="Claim task for 20 min" />
      )}
    </section>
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
    <div className={s.stack} style={{ gap: 10 }}>
      <button type="button" className={cx(s.btn, s.btnPrimary, s.btnBlock, css.btnLarge)} disabled={action.pending}
        onClick={() => void action.run(async () => {
          const result = await backend.claimTask(access.kind === "link"
            ? { linkSecret: access.linkSecret }
            : { taskId: task._id });
          onClaimed?.(result);
        })}>
        {action.pending ? "Claiming…" : label}
      </button>
      {action.error ? <div className={s.formError} role="alert">{action.error}</div> : null}
    </div>
  );
}
