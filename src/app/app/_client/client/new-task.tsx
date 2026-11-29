"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { CorridorSymbol } from "@/lib/celo-config";
import { useBackend, type Me, type Policy } from "../data/backend";
import { CORRIDORS, marketFor } from "../data/format";
import { useCorridorRates } from "../data/live-data";
import { formatLocal, formatUsd } from "../data/money";
import {
  osLabel, PAYMENT_METHODS, useMatchingTesters,
  type DeviceOs, type EstMinutes, type TaskKind, type TaskMeta, type TaskRequirements,
} from "../data/product";
import { KIND_LABEL } from "../tester/task-card";
import { buttonClass, Chip, cx, Field, s, Segmented, Skeleton, useAction } from "../ui/ui";
import { GlobeArt } from "./new-task-art";
import css from "./new-task.module.css";

type Visibility = "public" | "link_only";
type PayoutMode = "auto" | "manual";
type OsChoice = "any" | DeviceOs;

// Shown greyed in the fields and the preview until the client types their own.
const EXAMPLE_TITLE = "Pay with Pix at checkout";
const STEP_EXAMPLES = ["Add any product to the cart", "Enter a local address", "Pay and reach the confirmation page"];

const KINDS = (Object.keys(KIND_LABEL) as TaskKind[]).map((value) => ({ value, label: KIND_LABEL[value] }));
const MINUTES = ([2, 5, 10] as const).map((value) => ({ value: String(value) as `${EstMinutes}`, label: `${value} min` }));
const OS_OPTIONS: { value: OsChoice; label: string }[] = [
  { value: "any", label: "Any phone" },
  { value: "android", label: "Android" },
  { value: "ios", label: "iPhone" },
];

export function NewTaskScreen() {
  const backend = useBackend();
  const me = backend.useMe();
  const policy = backend.usePolicy();
  if (!me || !policy) return <FormSkeleton />;
  return <NewTaskForm me={me} policy={policy} />;
}

function NewTaskForm({ me, policy }: { me: Me; policy: Policy }) {
  const backend = useBackend();
  const router = useRouter();
  const balance = backend.useBalance();
  const { rates, live } = useCorridorRates();
  const action = useAction();

  const maxReward = Math.min(2, policy.maxPerTaskUsdt);
  const [url, setUrl] = useState(me.projectUrl ?? "");
  const [title, setTitle] = useState("");
  const [corridor, setCorridor] = useState<CorridorSymbol>(policy.allowedCorridors[0] ?? "wBRL");
  const [steps, setSteps] = useState(["", "", ""]);
  const [kind, setKind] = useState<TaskKind>("payment");
  const [minutes, setMinutes] = useState<`${EstMinutes}`>("5");
  const [os, setOs] = useState<OsChoice>("any");
  const [methods, setMethods] = useState<string[]>([]);
  const [reward, setReward] = useState(Math.min(1.5, maxReward));
  const [visibility, setVisibility] = useState<Visibility>("public");
  const [payoutMode, setPayoutMode] = useState<PayoutMode>(policy.defaultPayoutMode);

  const market = marketFor(corridor);
  const requirements: TaskRequirements = { ...(os !== "any" && { os }), ...(methods.length && { paymentMethods: methods }) };
  const matching = useMatchingTesters(market.code, requirements);
  const leftThisWeek = Math.max(0, policy.weeklyCapUsdt - policy.spentThisWeekUsdt);
  const filled = steps.map((step) => step.trim()).filter(Boolean);
  const host = hostOf(url);
  const meta: Omit<TaskMeta, "taskId"> = { kind, estMinutes: Number(minutes) as EstMinutes, requirements };
  const blocked = policy.paused ? "paused" : balance && balance.availableUsdt < reward ? "balance"
    : reward > leftThisWeek ? "week" : null;

  function pickCountry(next: CorridorSymbol) {
    setCorridor(next);
    // Payment methods are per country; keep only the ones the new country has.
    const available = PAYMENT_METHODS[marketFor(next).code];
    setMethods((current) => current.filter((method) => available.includes(method)));
  }

  function toggleMethod(method: string) {
    setMethods((current) => current.includes(method) ? current.filter((entry) => entry !== method) : [...current, method]);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked) return;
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
        ...meta,
      });
      router.push(`/app/tasks/${taskId}`);
    });
  }

  // Three fixed amounts read faster than a slider; a lower personal limit becomes the top option.
  const rewards = [...new Set([1, 1.5, 2].filter((value) => value < maxReward).concat(maxReward))];

  return (
    <>
      <Link href="/app" className={s.crumbLink}><span aria-hidden>←</span>Checks</Link>
      <h1 className={css.title}>New check</h1>

      <form className={css.layout} onSubmit={submit}>
        <div className={css.fields}>
          <Section title="What to check">
            <Field label="Link" htmlFor="task-url">
              <input id="task-url" className={s.input} type="url" inputMode="url" required
                placeholder="https://your-site.com/checkout" value={url}
                onChange={(event) => setUrl(event.target.value)} />
            </Field>
            <Field label="Name" htmlFor="task-title">
              <input id="task-title" className={s.input} required maxLength={80}
                placeholder={EXAMPLE_TITLE} value={title}
                onChange={(event) => setTitle(event.target.value)} />
            </Field>
            <div className={s.field}>
              <span className={s.label} id="steps-label">Steps</span>
              <StepList steps={steps} onChange={setSteps} />
            </div>
            <div className={css.row}>
              <div className={s.field}>
                <span className={s.label}>Kind</span>
                <Segmented label="Kind" value={kind} options={KINDS} onChange={setKind} />
              </div>
              <div className={s.field}>
                <span className={s.label}>Time needed</span>
                <Segmented label="Time needed" value={minutes} options={MINUTES} onChange={setMinutes} />
              </div>
            </div>
          </Section>

          <Section title="Who records it">
            <div className={s.field}>
              <div className={css.countries} role="radiogroup" aria-label="Country">
                {CORRIDORS.map((symbol) => {
                  const option = marketFor(symbol);
                  const allowed = policy.allowedCorridors.includes(symbol);
                  return (
                    <button key={symbol} type="button" role="radio" aria-checked={corridor === symbol} disabled={!allowed}
                      title={allowed ? `${option.city}, paid in ${symbol}` : "Turned off in your limits"}
                      className={cx(css.tile, css.country, corridor === symbol && css.on)} onClick={() => pickCountry(symbol)}>
                      <span className={css.tileTitle}>{option.country}</span>
                      <span className={css.tileText}>{allowed ? option.city : "Off in limits"}</span>
                    </button>
                  );
                })}
              </div>
              {matching !== undefined ? (
                <MatchingLine count={matching} country={market.country} os={os} methods={methods} visibility={visibility} />
              ) : null}
            </div>
            <div className={css.row}>
              <div className={s.field}>
                <span className={s.label}>Phone</span>
                <Segmented label="Phone" value={os} options={OS_OPTIONS} onChange={setOs} />
              </div>
              <div className={s.field}>
                <span className={s.label} id="methods-label">Must pay with</span>
                <div className={css.chips} role="group" aria-labelledby="methods-label">
                  {PAYMENT_METHODS[market.code].map((method) => (
                    <Chip key={method} selected={methods.includes(method)} onClick={() => toggleMethod(method)}>{method}</Chip>
                  ))}
                </div>
              </div>
            </div>
            <div className={s.field}>
              <span className={s.label} id="reward-label">Reward</span>
              <div className={css.rewards} role="radiogroup" aria-labelledby="reward-label">
                {rewards.map((value) => (
                  <button key={value} type="button" role="radio" aria-checked={reward === value}
                    className={cx(css.tile, css.reward, reward === value && css.on)} onClick={() => setReward(value)}>
                    <span>{formatUsd(value)}</span>
                    <span className={css.rewardLocal}>{formatLocal(corridor, value * rates[corridor])}</span>
                  </button>
                ))}
              </div>
            </div>
          </Section>

          <Section title="Rules">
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
          <div className={css.preview} aria-label="Preview of the check for the tester">
            <div className={css.previewStage}>
              <span className={css.previewLabel}>Tester&apos;s view</span>
              <GlobeArt corridor={corridor} />
              <span className={css.place}>{market.city}, {market.country}</span>
            </div>
            <div className={css.previewBody}>
              <div className={css.previewPay}>
                <span className={css.payLocal}>{formatLocal(corridor, reward * rates[corridor])}</span>
                <span className={css.payNote}>{formatUsd(reward)} · {corridor}{live ? "" : " · approximate rate"}</span>
              </div>
              <div>
                <h2 className={cx(css.previewTitle, !title.trim() && css.empty)}>{title.trim() || EXAMPLE_TITLE}</h2>
                <div className={css.previewFacts}>
                  {meta.estMinutes} min · {KIND_LABEL[kind]} · <span className={cx(!host && css.empty)}>{host || "your-site.com"}</span>
                </div>
              </div>
              <ol className={css.previewSteps}>
                {(filled.length ? filled : STEP_EXAMPLES).map((step, index) => (
                  <li key={index} className={filled.length ? undefined : css.empty}>{step}</li>
                ))}
              </ol>
              {os !== "any" || methods.length ? (
                <div className={css.previewChips}>
                  {[...(os !== "any" ? [osLabel(os)] : []), ...methods].map((label) => (
                    <span key={label} className={css.previewChip}>{label}</span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          {action.error ? <div className={s.formError} role="alert">{action.error}</div> : null}
          {blocked ? (
            <p className={css.blocked} role="status">
              {blocked === "paused" ? <>Spending is paused. <Link href="/app/wallet" className={s.textLink}>Resume in Balance</Link></>
                : blocked === "balance" ? <>{formatUsd(balance?.availableUsdt ?? 0)} available, this check needs {formatUsd(reward)}. <Link href="/app/wallet" className={s.textLink}>Add funds</Link></>
                  : <>Only {formatUsd(leftThisWeek)} left of this week’s limit. <Link href="/app/wallet" className={s.textLink}>Limits</Link></>}
            </p>
          ) : null}
          <button type="submit" className={buttonClass("primary", "large", css.publish)}
            disabled={action.pending || blocked !== null} aria-busy={action.pending || undefined}>
            {action.pending ? "Publishing…" : `Publish check · ${formatUsd(reward)}`}
          </button>
          {balance && !blocked ? (
            <p className={css.afterPublish}>{formatUsd(balance.availableUsdt)} available · {formatUsd(reward)} is held until you decide</p>
          ) : null}
        </aside>
      </form>
    </>
  );
}

/** "14 testers in Brazil have Android and Pix". Zero says so and how to get past it. */
function MatchingLine({ count, country, os, methods, visibility }: {
  count: number;
  country: string;
  os: OsChoice;
  methods: string[];
  visibility: Visibility;
}) {
  const needs = [...(os !== "any" ? [osLabel(os)] : []), ...methods];
  const have = needs.length ? ` have ${needs.length > 1 ? `${needs.slice(0, -1).join(", ")} and ${needs.at(-1)}` : needs[0]}` : " can take it now";
  if (count > 0) {
    return <p className={css.matching}><strong>{count} {count === 1 ? "tester" : "testers"}</strong> in {country}{have}</p>;
  }
  return (
    <p className={cx(css.matching, css.matchingNone)}>
      No testers in {country}{have.replace(" can take it now", "")} right now.{" "}
      {visibility === "public" ? "Ask for less, or send your own tester a direct link." : "Your link still works for anyone you send it to."}
    </p>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={css.section}>
      <h2 className={css.sectionTitle}>{title}</h2>
      {children}
    </section>
  );
}

/** First paint before the profile and limits load: the same two columns, blank. */
function FormSkeleton() {
  return (
    <div aria-busy>
      <Skeleton width={72} height={32} />
      <Skeleton width={180} height={34} className={css.title} />
      <div className={css.layout}>
        <div className={css.fields}>
          <div className={css.section}>
            <Skeleton width={120} height={22} />
            {[0, 1].map((index) => <Skeleton key={index} height={70} />)}
            <Skeleton height={150} />
          </div>
        </div>
        <div className={css.aside}><Skeleton height={520} radius={16} /></div>
      </div>
    </div>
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
