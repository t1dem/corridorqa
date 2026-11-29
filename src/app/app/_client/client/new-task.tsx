"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { CorridorSymbol } from "@/lib/celo-config";
import { useBackend, type Me, type Policy } from "../data/backend";
import { CORRIDORS, localAmount, marketFor, usd } from "../data/format";
import { useCorridorRates } from "../data/live-data";
import { cx, Field, flag, Loading, s, useAction } from "../ui/ui";
import { GlobeArt } from "./new-task-art";
import css from "./new-task.module.css";

type Visibility = "public" | "link_only";
type PayoutMode = "auto" | "manual";

// Shown greyed in the fields and the preview until the client types their own.
const EXAMPLE_TITLE = "Pay with Pix at checkout";
const STEP_EXAMPLES = ["Add any product to the cart", "Enter a local address", "Pay and reach the confirmation page"];

export function NewTaskScreen() {
  const backend = useBackend();
  const me = backend.useMe();
  const policy = backend.usePolicy();
  if (!me || !policy) return <Loading />;
  return <NewTaskForm me={me} policy={policy} />;
}

function NewTaskForm({ me, policy }: { me: Me; policy: Policy }) {
  const backend = useBackend();
  const router = useRouter();
  const { rates, live } = useCorridorRates();
  const action = useAction();

  const maxReward = Math.min(2, policy.maxPerTaskUsdt);
  const [url, setUrl] = useState(me.projectUrl ?? "");
  const [title, setTitle] = useState("");
  const [corridor, setCorridor] = useState<CorridorSymbol>(policy.allowedCorridors[0] ?? "wBRL");
  const [steps, setSteps] = useState(["", "", ""]);
  const [reward, setReward] = useState(Math.min(1.5, maxReward));
  const [visibility, setVisibility] = useState<Visibility>("public");
  const [payoutMode, setPayoutMode] = useState<PayoutMode>(policy.defaultPayoutMode);

  const market = marketFor(corridor);
  const leftThisWeek = Math.max(0, policy.weeklyCapUsdt - policy.spentThisWeekUsdt);
  const filled = steps.map((step) => step.trim()).filter(Boolean);
  const host = hostOf(url);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void action.run(async () => {
      const taskId = await backend.createTask({
        title,
        targetUrl: url,
        targetCountryCode: market.code,
        corridor,
        checklistPrompt: filled.join("\n"),
        rewardUsdt: reward,
        visibility,
        payoutMode,
      });
      router.push(`/app/tasks/${taskId}`);
    });
  }

  // Three fixed amounts read faster than a slider; a lower personal limit becomes the top option.
  const rewards = [...new Set([1, 1.5, 2].filter((value) => value < maxReward).concat(maxReward))];

  return (
    <>
      <div className={s.pageBar}>
        <Link href="/app" className={s.crumbLink}><span aria-hidden>←</span>Tasks</Link>
      </div>
      <h1 className={css.title}>New task</h1>

      <form className={css.layout} onSubmit={submit}>
        <div className={css.fields}>
          <Section title="What to test" text="The page the tester opens and what they do on it.">
            <Field label="Link" htmlFor="task-url">
              <input id="task-url" className={s.input} type="url" inputMode="url" required
                placeholder="https://your-site.com/checkout" value={url}
                onChange={(event) => setUrl(event.target.value)} />
            </Field>
            <Field label="Task name" htmlFor="task-title" hint="Testers see this first.">
              <input id="task-title" className={s.input} required maxLength={80}
                placeholder={EXAMPLE_TITLE} value={title}
                onChange={(event) => setTitle(event.target.value)} />
            </Field>
            <div className={s.field}>
              <span className={s.label} id="steps-label">Steps</span>
              <StepList steps={steps} onChange={setSteps} />
              <div className={s.hint}>The agent checks the video against each step.</div>
            </div>
          </Section>

          <Section title="Tester" text="A real person in this country records the steps on their phone.">
            <div className={css.countries} role="radiogroup" aria-label="Country">
              {CORRIDORS.map((symbol) => {
                const option = marketFor(symbol);
                const allowed = policy.allowedCorridors.includes(symbol);
                return (
                  <button key={symbol} type="button" role="radio" aria-checked={corridor === symbol} disabled={!allowed}
                    title={allowed ? `${option.city}, paid in ${symbol}` : "Turned off in your wallet limits"}
                    className={cx(css.tile, css.country, corridor === symbol && css.on)} onClick={() => setCorridor(symbol)}>
                    <span className={css.flag} aria-hidden>{flag(option.code)}</span>
                    <span className={css.tileTitle}>{option.country}</span>
                    <span className={css.tileText}>{allowed ? option.city : "Off in limits"}</span>
                  </button>
                );
              })}
            </div>
            <div className={s.field}>
              <span className={s.label} id="reward-label">Reward</span>
              <div className={css.rewards} role="radiogroup" aria-labelledby="reward-label">
                {rewards.map((value) => (
                  <button key={value} type="button" role="radio" aria-checked={reward === value}
                    className={cx(css.tile, css.reward, reward === value && css.on)} onClick={() => setReward(value)}>
                    {usd(value)}
                  </button>
                ))}
              </div>
              <div className={s.hint}>
                {usd(leftThisWeek)} left this week. <Link href="/app/wallet" className={s.textLink}>Limits</Link>
              </div>
              {reward > leftThisWeek ? (
                <div className={s.formError}>This is more than you have left this week, so the payout would be blocked.</div>
              ) : null}
            </div>
          </Section>

          <Section title="Rules" text="Who can take the task and when the tester gets paid.">
            <div className={css.pair} role="radiogroup" aria-label="Who can take it">
              <Option on={visibility === "public"} onClick={() => setVisibility("public")}
                title={`Any tester in ${market.country}`} text="Listed for 48 hours. First to take it records." />
              <Option on={visibility === "link_only"} onClick={() => setVisibility("link_only")}
                title="Only people with the link" text="Not listed. For your team or testers you trust." />
            </div>
            <div className={css.pair} role="radiogroup" aria-label="When the video arrives">
              <Option on={payoutMode === "manual"} onClick={() => setPayoutMode("manual")}
                title="I review first" text="You watch the video and approve the payment." />
              <Option on={payoutMode === "auto"} onClick={() => setPayoutMode("auto")}
                title="Pay automatically" text="Paid as soon as the video passes every check." />
            </div>
          </Section>
        </div>

        <aside className={css.aside}>
          <div className={css.preview} aria-label="Preview of the task for the tester">
            <div className={css.previewStage}>
              <span className={css.previewLabel}>Tester&apos;s view</span>
              <GlobeArt corridor={corridor} />
              <span className={css.place}>{flag(market.code)} {market.city}, {market.country}</span>
            </div>
            <div className={css.previewBody}>
              <div>
                <h2 className={cx(css.previewTitle, !title.trim() && css.empty)}>{title.trim() || EXAMPLE_TITLE}</h2>
                <div className={cx(css.previewHost, !host && css.empty)}>{host || "your-site.com"}</div>
              </div>
              <ol className={css.previewSteps}>
                {(filled.length ? filled : STEP_EXAMPLES).map((step, index) => (
                  <li key={index} className={filled.length ? undefined : css.empty}>{step}</li>
                ))}
              </ol>
              <div className={css.previewPay}>
                <span className={css.payLocal}>{localAmount(corridor, reward * rates[corridor])}</span>
                <span className={css.payNote}>
                  {usd(reward)}{live ? "" : " · approximate rate"} · {payoutMode === "auto" ? "paid when the video passes" : "paid after your review"}
                </span>
              </div>
            </div>
          </div>

          {action.error ? <div className={s.formError} role="alert">{action.error}</div> : null}
          {policy.paused ? (
            <p className={s.hint}>Spending is paused. Resume it in <Link href="/app/wallet" className={s.textLink}>Wallet</Link> to publish.</p>
          ) : null}
          <button type="submit" className={cx(s.btn, s.btnPrimary, css.publish)}
            disabled={action.pending || policy.paused}>
            {action.pending ? "Publishing…" : `Publish task · ${usd(reward)}`}
          </button>
        </aside>
      </form>
    </>
  );
}

function Section({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <section className={css.section}>
      <div className={css.sectionHead}>
        <h2 className={css.sectionTitle}>{title}</h2>
        <p className={css.sectionText}>{text}</p>
      </div>
      {children}
    </section>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** One input per step: Enter adds the next one, Backspace on an empty step removes it, a pasted list splits into steps. */
function StepList({ steps, onChange }: { steps: string[]; onChange(steps: string[]): void }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);

  function focus(index: number) {
    requestAnimationFrame(() => refs.current[index]?.focus());
  }

  function update(index: number, value: string) {
    onChange(steps.map((step, i) => (i === index ? value : step)));
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.key === "Enter") {
      event.preventDefault();
      onChange([...steps.slice(0, index + 1), "", ...steps.slice(index + 1)]);
      focus(index + 1);
    } else if (event.key === "Backspace" && steps[index] === "" && steps.length > 1) {
      event.preventDefault();
      onChange(steps.filter((_, i) => i !== index));
      focus(Math.max(0, index - 1));
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>, index: number) {
    const lines = event.clipboardData.getData("text").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length < 2) return;
    event.preventDefault();
    const rest = steps.slice(index + 1);
    onChange([...steps.slice(0, index), ...lines, ...(rest.length ? rest : [])]);
    focus(index + lines.length - 1);
  }

  return (
    <div className={css.steps}>
      <ol className={css.stepList} aria-labelledby="steps-label">
        {steps.map((step, index) => (
          <li key={index} className={css.step}>
            <span className={css.stepNumber} aria-hidden>{index + 1}</span>
            <input ref={(node) => { refs.current[index] = node; }} className={css.stepInput}
              aria-label={`Step ${index + 1}`} value={step} required={index === 0}
              placeholder={STEP_EXAMPLES[index] ?? "Next step"}
              onChange={(event) => update(index, event.target.value)}
              onKeyDown={(event) => onKeyDown(event, index)}
              onPaste={(event) => onPaste(event, index)} />
            {steps.length > 1 ? (
              <button type="button" className={css.stepRemove} aria-label={`Remove step ${index + 1}`}
                onClick={() => onChange(steps.filter((_, i) => i !== index))}>×</button>
            ) : null}
          </li>
        ))}
      </ol>
      <button type="button" className={css.addStep}
        onClick={() => { onChange([...steps, ""]); focus(steps.length); }}>
        <span aria-hidden>+</span>Add step
      </button>
    </div>
  );
}

function Option({ on, title, text, onClick }: { on: boolean; title: ReactNode; text: string; onClick(): void }) {
  return (
    <button type="button" role="radio" aria-checked={on} className={cx(css.tile, css.option, on && css.on)} onClick={onClick}>
      <span className={css.radio} aria-hidden />
      <span className={css.tileTitle}>{title}</span>
      <span className={css.tileText}>{text}</span>
    </button>
  );
}
