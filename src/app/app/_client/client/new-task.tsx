"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { CorridorSymbol } from "@/lib/celo-config";
import { rewardToUnits, unitsToUsdt } from "@/lib/ledger-money";
import { useBackend, type Me, type Policy } from "../data/backend-core";
import { CORRIDORS, marketFor } from "../data/format";
import { useCorridorRates } from "../data/live-data";
import { formatLocal, formatUsd } from "../data/money";
import {
  osLabel, PAYMENT_METHODS, useMatchingTesters,
  type DeviceOs, type EstMinutes, type TaskKind, type TaskMeta, type TaskRequirements,
} from "../data/product";
import { IconDown } from "@/components/icons";
import { KIND_LABEL, TaskCard } from "../tester/task-card";
import { BackLink, buttonClass, Chip, cx, Field, s, Segmented, Skeleton, useAction } from "../ui/ui";
import css from "./new-task.module.css";

type Visibility = "public" | "link_only";
type PayoutMode = "auto" | "manual";
type OsChoice = "any" | DeviceOs;

// Shown greyed in the fields, and in the tester preview, until the client types their own.
const EXAMPLE_TITLE = "Pay with Pix at checkout";
const STEP_EXAMPLES = ["Add any product to the cart", "Enter a local address", "Pay and see the confirmation"];
const MAX_CHECKLIST_STEPS = 10;
const MAX_CHECKLIST_STEP_LENGTH = 240;
const MAX_CHECKLIST_LENGTH = 4_096;
const MAX_TARGET_URL_LENGTH = 2_048;
const MAX_TITLE_LENGTH = 80;
const EXAMPLE_URL = "https://your-site.com";
const LISTED_FOR = 48 * 3_600_000;

function canonicalHttpsUrl(value: string) {
  const input = value.trim();
  if (!/^https:\/\//i.test(input)) return null;
  try {
    const url = new URL(input);
    return url.protocol === "https:" && url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

const KINDS = (Object.keys(KIND_LABEL) as TaskKind[]).map((value) => ({ value, label: KIND_LABEL[value] }));
const MINUTES = ([2, 5, 10] as const).map((value) => ({ value: String(value) as `${EstMinutes}`, label: `${value} min` }));
const OS_OPTIONS: { value: OsChoice; label: string }[] = [
  { value: "any", label: "Any phone" },
  { value: "android", label: "Android" },
  { value: "ios", label: "iPhone" },
];
const VISIBILITY_OPTIONS: { value: Visibility; label: string }[] = [
  { value: "public", label: "Listed" },
  { value: "link_only", label: "Link only" },
];
const PAYOUT_OPTIONS: { value: PayoutMode; label: string }[] = [
  { value: "manual", label: "I review first" },
  { value: "auto", label: "Pay automatically" },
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
  const { rates } = useCorridorRates();
  const action = useAction();
  const publishStarted = useRef(false);
  const [publishLocked, setPublishLocked] = useState(false);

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
  const rewardUnits = rewardToUnits(reward);
  const leftThisWeekUnits = Math.max(0, rewardToUnits(policy.weeklyCapUsdt) - rewardToUnits(policy.spentThisWeekUsdt));
  const leftThisWeek = unitsToUsdt(leftThisWeekUnits);
  const filled = steps.map((step) => step.trim()).filter(Boolean);
  // Name is optional: the first step says what the check is about well enough.
  const name = title.trim() || (filled[0] ?? "").slice(0, MAX_TITLE_LENGTH);
  const meta: Omit<TaskMeta, "taskId"> = { kind, estMinutes: Number(minutes) as EstMinutes, requirements };
  const blocked = policy.paused ? "paused" : balance === undefined ? "loading"
    : rewardToUnits(balance.availableUsdt) < rewardUnits ? "balance" : rewardUnits > leftThisWeekUnits ? "week" : null;

  function pickCountry(next: CorridorSymbol) {
    setCorridor(next);
    // Payment methods are per country; keep only the ones the new country has.
    const available = PAYMENT_METHODS[marketFor(next).code];
    setMethods((current) => current.filter((method) => available.includes(method)));
  }

  function toggleMethod(method: string) {
    setMethods((current) => current.includes(method) ? current.filter((entry) => entry !== method) : [...current, method]);
  }

  function validateInput() {
    const targetUrl = canonicalHttpsUrl(url);
    if (!targetUrl) return { error: "Enter a valid HTTPS URL." } as const;
    const checklistPrompt = filled.join("\n").trim();
    if (!checklistPrompt) return { error: "Add at least one step." } as const;
    if (checklistPrompt.length > MAX_CHECKLIST_LENGTH || targetUrl.length > MAX_TARGET_URL_LENGTH) {
      return { error: "Use at most 4,096 characters for the checklist and 2,048 for the target URL." } as const;
    }
    if (filled.length > MAX_CHECKLIST_STEPS || filled.some((step) => step.length > MAX_CHECKLIST_STEP_LENGTH)) {
      return { error: "Use at most 10 steps of 240 characters each." } as const;
    }
    return { error: null, title: name, checklistPrompt, targetUrl } as const;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || publishStarted.current) return;
    const input = validateInput();
    if (input.error) {
      action.setError(input.error);
      return;
    }
    publishStarted.current = true;
    setPublishLocked(true);
    void action.run(async () => {
      const taskId = await backend.createTask({
        title: input.title,
        targetUrl: input.targetUrl,
        targetCountryCode: market.code,
        corridor,
        checklistPrompt: input.checklistPrompt,
        rewardUsdt: reward,
        visibility,
        payoutMode,
        ...meta,
      });
      router.push(`/app/tasks/${taskId}`);
    }).then((published) => {
      if (!published) {
        publishStarted.current = false;
        setPublishLocked(false);
      }
    });
  }

  // Three fixed amounts read faster than a slider; a lower personal limit becomes the top option.
  const rewards = [...new Set([1, 1.5, 2].filter((value) => value < maxReward).concat(maxReward))];

  return (
    <>
      <BackLink href="/app">Checks</BackLink>
      <h1 className={css.title}>New check</h1>

      <form className={css.layout} onSubmit={submit} noValidate>
        <div className={css.fields}>
          <Section title="What to check">
            <Field label="Link" htmlFor="task-url">
              <input id="task-url" className={s.input} type="url" inputMode="url" required
                placeholder="https://your-site.com/checkout" value={url}
                onChange={(event) => setUrl(event.target.value)} />
            </Field>
            <div className={s.field}>
              <span className={s.label} id="steps-label">Steps</span>
              <StepList steps={steps} onChange={setSteps} />
            </div>
            <Field label="Name" htmlFor="task-title" hint="Optional. Testers see it as the title; without it they see step 1.">
              <input id="task-title" className={s.input} maxLength={MAX_TITLE_LENGTH}
                placeholder={filled[0] ?? EXAMPLE_TITLE} value={title}
                onChange={(event) => setTitle(event.target.value)} />
            </Field>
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
            <div className={s.field}>
              <span className={s.label} id="reward-label">Reward</span>
              <div className={css.rewards} role="radiogroup" aria-labelledby="reward-label">
                {rewards.map((value) => (
                  <button key={value} type="button" role="radio" aria-checked={reward === value}
                    className={cx(css.tile, css.reward, reward === value && css.on)} onClick={() => setReward(value)}>
                    <span>{formatUsd(value)}</span>
                    <span className={css.rewardLocal}>≈ {formatLocal(corridor, value * rates[corridor])}</span>
                  </button>
                ))}
              </div>
            </div>
          </Section>

          {/* Everything here has a sensible default, so it stays one line until the client wants to change it. */}
          <details className={css.more}>
            <summary className={css.moreSummary}>
              <span className={css.moreTitle}>Settings</span>
              <span className={css.moreText}>
                {[
                  KIND_LABEL[kind], `${minutes} min`, os === "any" ? "Any phone" : osLabel(os),
                  methods.length ? methods.join(", ") : "Any way to pay",
                  visibility === "public" ? "Listed 48 h" : "Link only",
                  payoutMode === "manual" ? "You approve the payment" : "Paid automatically",
                ].join(" · ")}
              </span>
              <IconDown size={16} className={css.moreIcon} aria-hidden />
            </summary>
            <div className={css.moreBody}>
              <div className={css.row}>
                <Setting label="Kind">
                  <Segmented label="Kind" value={kind} options={KINDS} onChange={setKind} />
                </Setting>
                <Setting label="Time needed">
                  <Segmented label="Time needed" value={minutes} options={MINUTES} onChange={setMinutes} />
                </Setting>
              </div>
              <div className={css.row}>
                <Setting label="Phone">
                  <Segmented label="Phone" value={os} options={OS_OPTIONS} onChange={setOs} />
                </Setting>
                <Setting label="Must pay with" id="methods-label">
                  <div className={css.chips} role="group" aria-labelledby="methods-label">
                    <Chip selected={methods.length === 0} onClick={() => setMethods([])}>Any</Chip>
                    {PAYMENT_METHODS[market.code].map((method) => (
                      <Chip key={method} selected={methods.includes(method)} onClick={() => toggleMethod(method)}>{method}</Chip>
                    ))}
                  </div>
                </Setting>
              </div>
              <div className={css.row}>
                <Setting label="Who can take it"
                  hint={visibility === "public" ? `Any tester in ${market.country}, for 48 hours.` : "Not listed. You send the link."}>
                  <Segmented label="Who can take it" value={visibility} options={VISIBILITY_OPTIONS} onChange={setVisibility} />
                </Setting>
                <Setting label="When the video arrives"
                  hint={payoutMode === "manual" ? "You approve each payment." : "Paid when the video passes."}>
                  <Segmented label="When the video arrives" value={payoutMode} options={PAYOUT_OPTIONS} onChange={setPayoutMode} />
                </Setting>
              </div>
            </div>
          </details>
        </div>

        <aside className={css.aside}>
          <TesterPreview country={market.country} rate={rates[corridor]} meta={meta} task={{
            corridor, rewardUsdt: reward,
            title: name || EXAMPLE_TITLE,
            targetUrl: canonicalHttpsUrl(url) ?? EXAMPLE_URL,
            checklistPrompt: (filled.length ? filled : STEP_EXAMPLES).join("\n"),
          }} />
          {action.error ? <div className={s.formError} role="alert">{action.error}</div> : null}
          {blocked && blocked !== "loading" ? (
            <p className={css.blocked} role="status">
              {blocked === "paused" ? <>Spending is paused. <Link href="/app/wallet" className={s.textLink}>Resume in Balance</Link></>
                : blocked === "balance" ? <>{formatUsd(balance?.availableUsdt ?? 0)} available, this check needs {formatUsd(reward)}. <Link href="/app/wallet" className={s.textLink}>Add funds</Link></>
                  : <>Only {formatUsd(leftThisWeek)} left of this week’s limit. <Link href="/app/wallet" className={s.textLink}>Limits</Link></>}
            </p>
          ) : null}
          <button type="submit" className={buttonClass("primary", "large", css.publish)}
            disabled={action.pending || publishLocked || blocked !== null} aria-busy={action.pending || publishLocked || undefined}>
            {action.pending || publishLocked ? "Publishing…" : `Publish check · ${formatUsd(reward)}`}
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
  const have = needs.length ? ` have ${needs.length > 1 ? `${needs.slice(0, -1).join(", ")} and ${needs.at(-1)}` : needs[0]}` : " match these requirements";
  if (count > 0) {
    return <p className={css.matching}><strong>{count} {count === 1 ? "tester" : "testers"}</strong> in {country}{have}</p>;
  }
  return (
    <p className={cx(css.matching, css.matchingNone)}>
      No testers in {country}{have} right now.{" "}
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
        <div className={css.aside}><Skeleton height={48} /></div>
      </div>
    </div>
  );
}

/** One block, a row per step: Enter adds the next one, Backspace on an empty step removes it, a pasted list splits into steps. */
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
      if (steps.length < MAX_CHECKLIST_STEPS) {
        onChange([...steps.slice(0, index + 1), "", ...steps.slice(index + 1)]);
        focus(index + 1);
      }
    } else if (event.key === "Backspace" && steps[index] === "" && steps.length > 1) {
      event.preventDefault();
      onChange(steps.filter((_, i) => i !== index));
      focus(Math.max(0, index - 1));
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>, index: number) {
    const pasted = event.clipboardData.getData("text").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (pasted.length < 2) return;
    event.preventDefault();
    const rest = steps.slice(index + 1);
    const room = Math.max(0, MAX_CHECKLIST_STEPS - index - rest.length);
    const lines = pasted.slice(0, room).map((line) => line.slice(0, MAX_CHECKLIST_STEP_LENGTH));
    if (!lines.length) return;
    onChange([...steps.slice(0, index), ...lines, ...rest]);
    focus(index + lines.length - 1);
  }

  return (
    <div className={css.steps}>
      <ol className={css.stepList} aria-labelledby="steps-label">
        {steps.map((step, index) => (
          <li key={index} className={cx(css.step, step !== "" && css.stepFilled)}>
            <span className={css.stepNumber} aria-hidden>{index + 1}</span>
            <input ref={(node) => { refs.current[index] = node; }} className={css.stepInput}
              aria-label={`Step ${index + 1}`} value={step} required={index === 0} maxLength={MAX_CHECKLIST_STEP_LENGTH}
              placeholder={STEP_EXAMPLES[index] ?? "Next step"}
              onChange={(event) => update(index, event.target.value)}
              onKeyDown={(event) => onKeyDown(event, index)}
              onPaste={(event) => onPaste(event, index)} />
            {/* Only filled rows get ×: an empty example row is skipped on publish, and Backspace clears it. */}
            {step !== "" && steps.length > 1 ? (
              <button type="button" className={css.stepRemove} aria-label={`Remove step ${index + 1}`}
                onClick={() => onChange(steps.filter((_, i) => i !== index))}>×</button>
            ) : null}
          </li>
        ))}
      </ol>
      {steps.length < MAX_CHECKLIST_STEPS ? (
        <button type="button" className={css.addStep}
          onClick={() => {
            onChange([...steps, ""]);
            focus(steps.length);
          }}>
          <span aria-hidden>+</span>Add step
        </button>
      ) : null}
    </div>
  );
}

function Setting({ label, id, hint, children }: { label: string; id?: string; hint?: string; children: ReactNode }) {
  return (
    <div className={s.field}>
      <span className={s.label} id={id}>{label}</span>
      {children}
      {hint ? <span className={css.settingHint}>{hint}</span> : null}
    </div>
  );
}

/**
 * The card testers will get, drawn live from the form inside a phone: the reward in their money, the name, the steps.
 * Decorative for screen readers: everything on it is already in the fields.
 */
function TesterPreview({ country, rate, meta, task }: {
  country: string;
  rate: number;
  meta: Omit<TaskMeta, "taskId">;
  task: { corridor: CorridorSymbol; rewardUsdt: number; title: string; targetUrl: string; checklistPrompt: string };
}) {
  // Far from expiry, so the card shows no countdown; fixed so the preview doesn't re-render on a clock.
  const [now] = useState(() => Date.now());
  return (
    <figure className={css.preview} aria-hidden>
      <div className={css.phone}>
        <div className={css.screen}>
          <p className={css.screenTitle}>Tasks in {country}</p>
          <TaskCard task={{ _id: "preview", expiresAt: now + LISTED_FOR, ...task }} rate={rate} now={now}
            meta={{ taskId: "preview", ...meta }} />
        </div>
      </div>
    </figure>
  );
}
