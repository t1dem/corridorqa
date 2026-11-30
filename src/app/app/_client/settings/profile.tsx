"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { isAddress } from "viem";
import { IconGitHub, IconGoogle, IconLock, IconSignOut, IconUser } from "@/components/icons";
import { MARKET_LIST } from "@/components/model";
import { celoscanAddressUrl, CORRIDOR_TOKENS } from "@/lib/celo-config";
import { connectBrowserWallet } from "@/lib/firebase";
import { useBackend, type Me } from "../data/backend";
import { errorMessage, marketFor } from "../data/format";
import { formatLocal } from "../data/money";
import {
  LEVELS, osLabel, PAYMENT_METHODS, TRUSTED_AFTER, useEarnings, useTesterProfile,
  type CountryCode, type DeviceOs, type TesterProfile,
} from "../data/product";
import { useTesterBackend } from "../data/tester-backend";
import { buttonClass, Chip, cx, Dropdown, s, Segmented, Skeleton, useAction } from "../ui/ui";
import { Email, useHideEmail } from "../ui/private-email";
import { SettingRow, settingInput, SettingsGroup, type SaveStatus } from "../ui/settings";
import { useToast } from "../ui/toast";
import css from "./profile.module.css";

type ProfilePatch = Parameters<ReturnType<typeof useBackend>["updateProfile"]>[0];
type Role = Me["activeRole"];

const PROVIDER: Record<Me["authProvider"], { name: string; icon: ReactNode }> = {
  google: { name: "Google", icon: <IconGoogle size={16} /> },
  github: { name: "GitHub", icon: <IconGitHub size={16} /> },
  password: { name: "email and password", icon: <IconLock size={16} /> },
};

/** Languages a tester in each country is likely to record in; English everywhere. */
const LANGUAGES: Record<CountryCode, readonly string[]> = {
  BR: ["Portuguese", "English", "Spanish"],
  NG: ["English", "Yoruba", "Hausa", "Igbo"],
  ID: ["Indonesian", "English", "Javanese"],
  CO: ["Spanish", "English"],
  AR: ["Spanish", "English"],
};

const OS_OPTIONS = [
  { value: "android", label: osLabel("android") },
  { value: "ios", label: osLabel("ios") },
] as const satisfies readonly { value: DeviceOs; label: string }[];

export function ProfileScreen() {
  const backend = useBackend();
  const me = backend.useMe();
  if (!me) return <ProfileSkeleton />;
  const tester = me.activeRole === "tester";

  return (
    <div className={css.page}>
      {tester ? <TesterHead me={me} /> : <ClientHead me={me} />}

      <SettingsGroup title="Profile">
        <TextSetting id="profile-name" label="Name" value={me.name} required autoComplete="name"
          toPatch={(name) => ({ name: name ?? me.name })} />
        <TextSetting id="profile-contact" label="Handle" placeholder="@handle" value={me.contactHandle}
          hint={tester ? "Clients see it next to your videos." : "Telegram or X, if testers should reach you."}
          toPatch={(contactHandle) => ({ contactHandle })} />
        {tester ? null : (
          <>
            <TextSetting id="profile-project" label="Project" placeholder="My shop" value={me.projectName}
              toPatch={(projectName) => ({ projectName })} />
            <TextSetting id="profile-url" label="Main site" hint="Filled in on every new check." type="url"
              inputMode="url" placeholder="https://your-site.com" value={me.projectUrl}
              toPatch={(projectUrl) => ({ projectUrl })} />
          </>
        )}
      </SettingsGroup>

      {tester ? <PhoneGroup me={me} /> : null}
      {tester ? (
        <SettingsGroup title="Payouts">
          <WalletSetting me={me} />
        </SettingsGroup>
      ) : null}

      <TelegramGroup role={me.activeRole} />

      <SettingsGroup title="Account">
        {me.email ? <HideEmailRow /> : null}
        <SignInRow me={me} />
      </SettingsGroup>
    </div>
  );
}

function Avatar({ me }: { me: Me }) {
  return (
    <span className={css.avatar} aria-hidden>
      {me.avatarUrl ? <img src={me.avatarUrl} alt="" /> : me.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function ClientHead({ me }: { me: Me }) {
  return (
    <header className={css.head}>
      <Avatar me={me} />
      <div className={css.headText}>
        <h1 className={css.h1}>{me.name}</h1>
        <p className={css.headSub}>
          {me.projectName}{me.projectName && me.email ? " · " : null}{me.email ? <Email value={me.email} /> : null}
        </p>
      </div>
    </header>
  );
}

/** A tester's standing: level, what it unlocks, and how far the next one is. */
function TesterHead({ me }: { me: Me }) {
  const profile = useTesterProfile();
  const earnings = useEarnings();
  const reputation = profile?.reputation;
  const left = reputation ? Math.max(0, TRUSTED_AFTER - reputation.videosApproved) : 0;

  return (
    <header className={css.head}>
      <Avatar me={me} />
      <div className={css.headText}>
        <h1 className={css.h1}>{me.name}</h1>
        {reputation ? (
          <p className={css.headSub}>
            <strong>{LEVELS[reputation.level].label} tester</strong>
            {" · "}{reputation.videosApproved} approved of {reputation.videosSent}
            {earnings && earnings.allTimeUsd > 0
              ? ` · ${formatLocal(earnings.corridor, earnings.allTimeLocal)} earned` : null}
          </p>
        ) : profile === null ? (
          <p className={css.headSub}>Set up your phone and payments below.</p>
        ) : <Skeleton width={260} height={20} />}
        {reputation && reputation.level === "new" ? (
          <p className={css.headNext}>
            {left === 0 ? "Keep approvals above 80% to reach Trusted" : `${left} more approved ${left === 1 ? "video" : "videos"} to Trusted`}
          </p>
        ) : null}
      </div>
    </header>
  );
}

function ProfileSkeleton() {
  return (
    <div className={css.page} aria-busy>
      <header className={css.head}>
        <Skeleton width={56} height={56} radius="50%" />
        <div className={css.headText}><Skeleton width={180} height={28} /><Skeleton width={260} height={20} /></div>
      </header>
      <Skeleton height={20} width={80} />
      <Skeleton height={192} radius={12} className={css.skeletonPanel} />
    </div>
  );
}

/** Saves one field the moment it's committed: no Save buttons, and nothing to read unless it fails. */
function useFieldSave() {
  const backend = useBackend();
  const [status, setStatus] = useState<SaveStatus>({ error: null });

  const save = useCallback(async (patch: () => ProfilePatch | Promise<ProfilePatch>) => {
    setStatus({ error: null });
    try {
      await backend.updateProfile(await patch());
      return true;
    } catch (failure) {
      setStatus({ error: errorMessage(failure) });
      return false;
    }
  }, [backend]);

  return { status, save };
}

/** Text input that saves on blur or Enter; Escape puts the saved value back. */
function useCommittedText(initial: string | null | undefined, onCommit: (next: string | null) => Promise<boolean>, required?: boolean) {
  const [draft, setDraft] = useState(initial ?? "");
  const committed = useRef(initial ?? "");

  function commit() {
    const next = draft.trim();
    if (next === committed.current) return;
    if (required && !next) {
      setDraft(committed.current);
      return;
    }
    void onCommit(next || null).then((ok) => { if (ok) committed.current = next; });
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") event.currentTarget.blur();
    if (event.key === "Escape") setDraft(committed.current);
  }

  return { draft, setDraft, committed, commit, onKeyDown };
}

function TextSetting({ id, label, hint, value, placeholder, required, type, inputMode, autoComplete, toPatch }: {
  id: string;
  label: string;
  hint?: ReactNode;
  value: string | null | undefined;
  placeholder?: string;
  required?: boolean;
  type?: "text" | "url";
  inputMode?: "text" | "url";
  autoComplete?: string;
  toPatch(next: string | null): ProfilePatch;
}) {
  const { status, save } = useFieldSave();
  const field = useCommittedText(value, (next) => save(() => toPatch(next)), required);

  return (
    <SettingRow label={label} hint={hint} htmlFor={id} status={status}>
      <input id={id} className={cx(s.input, settingInput)} type={type ?? "text"} inputMode={inputMode}
        autoComplete={autoComplete ?? "off"} placeholder={placeholder} value={field.draft}
        onChange={(event) => field.setDraft(event.target.value)} onBlur={field.commit} onKeyDown={field.onKeyDown} />
    </SettingRow>
  );
}

type PhoneDraft = Pick<TesterProfile, "os" | "deviceModel" | "carrier" | "paymentMethods" | "languages"> & {
  countryCode?: CountryCode;
};

const COUNTRY_OPTIONS = [
  { value: "" as const, label: "Choose a country" },
  ...MARKET_LIST.map(({ code, country }) => ({ value: code, label: country })),
];

function draftOf(profile: TesterProfile | null | undefined, country: CountryCode | undefined): PhoneDraft {
  return {
    countryCode: country,
    os: profile?.os ?? "android",
    deviceModel: profile?.deviceModel ?? "",
    carrier: profile?.carrier ?? "",
    paymentMethods: profile?.paymentMethods ?? [],
    languages: profile?.languages ?? (country ? [LANGUAGES[country][0]] : ["English"]),
  };
}

/**
 * Phone, carrier, payment methods and languages decide which tasks match, so they save together (the backend
 * checks them as one profile) with one Save, instead of each chip firing a request.
 */
function PhoneGroup({ me }: { me: Me }) {
  const backend = useTesterBackend();
  const profile = useTesterProfile();
  const savedCountry = me.countryCode ?? undefined;
  const action = useAction();
  const toast = useToast();
  const [draft, setDraft] = useState<PhoneDraft>(() => draftOf(profile, savedCountry));
  const [saved, setSaved] = useState<PhoneDraft>(draft);
  const loaded = useRef(Boolean(profile));

  // The profile arrives after the first render on a cold load; take it once, never over the tester's edits.
  useEffect(() => {
    if (!profile || loaded.current) return;
    loaded.current = true;
    const next = draftOf(profile, savedCountry);
    setDraft(next);
    setSaved(next);
  }, [profile, savedCountry]);

  const country = draft.countryCode;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const set = <Key extends keyof PhoneDraft>(key: Key, value: PhoneDraft[Key]) => setDraft((current) => ({ ...current, [key]: value }));
  const toggle = (key: "paymentMethods" | "languages", value: string) => set(key,
    draft[key].includes(value) ? draft[key].filter((entry) => entry !== value) : [...draft[key], value]);
  const methods = country ? PAYMENT_METHODS[country] : [];
  const languages = [...new Set([...(country ? LANGUAGES[country] : ["English"]), ...draft.languages])];

  return (
    <SettingsGroup title="Phone and payments">
      <SettingRow label="Country" htmlFor="tester-country">
        <Dropdown id="tester-country" label="Country" value={country ?? ""} options={COUNTRY_OPTIONS}
          onChange={(value) => {
            const next = value || undefined;
            setDraft((current) => ({
              ...current,
              countryCode: next,
              paymentMethods: next ? current.paymentMethods.filter((method) => PAYMENT_METHODS[next].includes(method)) : [],
              languages: !current.countryCode && next ? [LANGUAGES[next][0]] : current.languages,
            }));
          }} />
      </SettingRow>
      <SettingRow label="Phone">
        <Segmented label="Phone system" value={draft.os} options={OS_OPTIONS} onChange={(os) => set("os", os)} />
      </SettingRow>
      <SettingRow label="Model" htmlFor="phone-model">
        <input id="phone-model" className={cx(s.input, settingInput)} placeholder="Galaxy A15" value={draft.deviceModel}
          onChange={(event) => set("deviceModel", event.target.value)} />
      </SettingRow>
      <SettingRow label="Carrier" htmlFor="phone-carrier">
        <input id="phone-carrier" className={cx(s.input, settingInput)} placeholder={country === "BR" ? "Vivo" : "Your mobile network"}
          value={draft.carrier} onChange={(event) => set("carrier", event.target.value)} />
      </SettingRow>
      <SettingRow label="I can pay with" hint={country ? undefined : "Set your country first."}>
        <span className={css.chips}>
          {methods.map((method) => (
            <Chip key={method} selected={draft.paymentMethods.includes(method)} onClick={() => toggle("paymentMethods", method)}>{method}</Chip>
          ))}
        </span>
      </SettingRow>
      <SettingRow label="Languages">
        <span className={css.chips}>
          {languages.map((language) => (
            <Chip key={language} selected={draft.languages.includes(language)} onClick={() => toggle("languages", language)}>{language}</Chip>
          ))}
        </span>
      </SettingRow>
      {dirty || action.error ? (
        <div className={css.saveBar}>
          <span className={cx(action.error && s.tone_bad)}>{action.error ?? "Unsaved changes"}</span>
          <span className={css.saveButtons}>
            <button type="button" className={buttonClass("quiet", "small")} disabled={action.pending}
              onClick={() => { setDraft(saved); action.setError(null); }}>Undo</button>
            <button type="button" className={buttonClass("primary", "small")} disabled={action.pending || !dirty || !country}
              onClick={() => void action.run(async () => {
                await backend.updateTesterProfile({ ...draft, deviceModel: draft.deviceModel.trim(), carrier: draft.carrier.trim() });
                setSaved(draft);
                toast("Phone and payments saved.");
              })}>
              {action.pending ? "Saving…" : "Save"}
            </button>
          </span>
        </div>
      ) : null}
    </SettingsGroup>
  );
}

function countryName(country: CountryCode) {
  const token = Object.values(CORRIDOR_TOKENS).find((entry) => entry.countryCode === country);
  return token ? marketFor(token.symbol).country : country;
}

/**
 * One line per role: testers hear about new tasks for them, clients about videos waiting for a decision.
 * Connecting opens the bot in Telegram; the row flips to connected when the bot confirms.
 */
function TelegramGroup({ role }: { role: Role }) {
  const client = useBackend();
  const tester = useTesterBackend();
  const backend = role === "tester" ? tester : client;
  const status = backend.useTelegramStatus();
  const action = useAction();
  const toast = useToast();
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);

  useEffect(() => {
    if (!status?.linked) return;
    setWaiting(false);
    setUnconfirmed(false);
  }, [status?.linked]);

  useEffect(() => {
    if (!waiting) return;
    const timeout = window.setTimeout(() => {
      setWaiting(false);
      setUnconfirmed(true);
    }, 90_000);
    return () => window.clearTimeout(timeout);
  }, [waiting]);

  if (status === null) return null;
  const key = role === "tester" ? "testerEnabled" : "clientEnabled";
  const enabled = optimistic ?? status?.[key] ?? false;
  const what = role === "tester" ? "New tasks that match your phone" : "A video is waiting for your decision";

  return (
    <SettingsGroup title="Notifications">
      <SettingRow label="Telegram" hint={action.error ?? (!status ? undefined
        : !status.botUsername ? "Not set up on this server yet."
          : status.linked ? `Connected to @${status.botUsername}.`
            : waiting ? "Tap Start in Telegram, then come back."
              : unconfirmed ? "Connection wasn’t confirmed. Try again." : `Messages from @${status.botUsername}.`)}>
        {!status ? <Skeleton width={96} height={36} /> : !status.botUsername ? null : status.linked ? (
          <button type="button" className={buttonClass("quiet", "small")} disabled={action.pending}
            onClick={() => void action.run(() => backend.unlinkTelegram())}>
            {action.pending ? "Disconnecting…" : "Disconnect"}
          </button>
        ) : waiting ? (
          <span className={css.saveButtons}>
            <button type="button" className={buttonClass("secondary", "small")} disabled>Waiting for Telegram…</button>
            <button type="button" className={buttonClass("quiet", "small")} onClick={() => setWaiting(false)}>Cancel</button>
          </span>
        ) : (
          <button type="button" className={buttonClass("secondary", "small")} disabled={action.pending}
            onClick={() => void action.run(async () => {
              const link = await backend.createTelegramLink();
              setUnconfirmed(false);
              setWaiting(true);
              if (client.mode === "live") window.open(link.url, "_blank", "noopener");
            })}>
            {action.pending ? "Waiting for Telegram…" : "Connect"}
          </button>
        )}
      </SettingRow>
      {status?.linked ? (
        <SettingRow label={what} htmlFor="telegram-pref">
          <input id="telegram-pref" type="checkbox" role="switch" className={css.switch} checked={enabled}
            onChange={(event) => {
              const next = event.target.checked;
              setOptimistic(next);
              backend.setTelegramPreferences({ [key]: next }).then(
                () => setOptimistic(null),
                (failure: unknown) => {
                  setOptimistic(null);
                  toast(`Couldn’t change it: ${errorMessage(failure)}`, "bad");
                },
              );
            }} />
        </SettingRow>
      ) : null}
    </SettingsGroup>
  );
}

function WalletSetting({ me }: { me: Me }) {
  const { status, save } = useFieldSave();
  const [connecting, setConnecting] = useState(false);
  const field = useCommittedText(me.payoutAddress, (next) => save(() => {
    if (next && !isAddress(next)) throw new Error("Enter a wallet address that starts with 0x.");
    return { payoutAddress: next };
  }));
  const current = me.payoutAddress;

  function connect() {
    setConnecting(true);
    let connected = "";
    void save(async () => {
      connected = await connectBrowserWallet();
      return { payoutAddress: connected };
    }).then((ok) => {
      if (!ok) return;
      field.setDraft(connected);
      field.committed.current = connected;
    }).finally(() => setConnecting(false));
  }

  return (
    <SettingRow label="Wallet" htmlFor="payout-address" status={status}
      hint={current ? (
        <>Every payment goes here, on Celo. <a className={s.textLink} href={celoscanAddressUrl(current)} target="_blank" rel="noreferrer">CeloScan</a></>
      ) : "Your Celo address."}>
      <input id="payout-address" className={cx(s.input, settingInput, s.mono)} value={field.draft} placeholder="0x…"
        autoComplete="off" spellCheck={false} onChange={(event) => field.setDraft(event.target.value)}
        onBlur={field.commit} onKeyDown={field.onKeyDown} />
      <button type="button" className={buttonClass("secondary", "small")} disabled={connecting} onClick={connect}>
        {connecting ? "Connecting…" : "Connect"}
      </button>
    </SettingRow>
  );
}

/** Blurs the address everywhere it shows, for screenshots and screen sharing. Kept in this browser only. */
function HideEmailRow() {
  const [hidden, setHidden] = useHideEmail();
  return (
    <SettingRow label="Hide email" htmlFor="hide-email" hint="Blurs it on screen, for screenshots and screen sharing.">
      <input id="hide-email" type="checkbox" role="switch" className={css.switch} checked={hidden}
        onChange={(event) => setHidden(event.target.checked)} />
    </SettingRow>
  );
}

function SignInRow({ me }: { me: Me }) {
  const backend = useBackend();
  const action = useAction();
  const preview = backend.mode === "preview";

  return (
    <SettingRow icon={preview ? <IconUser size={16} /> : PROVIDER[me.authProvider].icon}
      label={preview ? "Sample account" : `Signed in with ${PROVIDER[me.authProvider].name}`}
      hint={action.error ?? (me.email ? <Email value={me.email} /> : undefined)}>
      {/* Red like the same action in the account menu, icon included. */}
      <button type="button" className={buttonClass("danger", "small")} disabled={action.pending}
        onClick={() => void action.run(() => backend.signOut())}>
        <IconSignOut size={15} />
        {preview ? "Exit preview" : action.pending ? "Signing out…" : "Sign out"}
      </button>
    </SettingRow>
  );
}
