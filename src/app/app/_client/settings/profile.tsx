"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { isAddress } from "viem";
import { IconGitHub, IconGoogle, IconLock, IconMonitor, IconMoon, IconSignOut, IconSun, IconUser } from "@/components/icons";
import { celoscanAddressUrl } from "@/lib/celo-config";
import { connectBrowserWallet } from "@/lib/firebase";
import { useBackend, type Me } from "../data/backend";
import { errorMessage } from "../data/format";
import { readThemePref, saveThemePref, type ThemePref } from "../shell/theme";
import { cx, Dropdown, Loading, s } from "../ui/ui";
import { SettingRow, settingInput, SettingsGroup, type SaveStatus } from "../ui/settings";
import css from "./profile.module.css";

type ProfilePatch = Parameters<ReturnType<typeof useBackend>["updateProfile"]>[0];

const PROVIDER: Record<Me["authProvider"], { name: string; icon: ReactNode }> = {
  google: { name: "Google", icon: <IconGoogle size={16} /> },
  github: { name: "GitHub", icon: <IconGitHub size={16} /> },
  password: { name: "email and password", icon: <IconLock size={16} /> },
};

const THEMES = [
  { value: "light", label: "Light", icon: <IconSun size={16} /> },
  { value: "dark", label: "Dark", icon: <IconMoon size={16} /> },
  { value: "system", label: "System", icon: <IconMonitor size={16} /> },
] as const;

export function ProfileScreen() {
  const backend = useBackend();
  const me = backend.useMe();
  if (!me) return <Loading />;
  const tester = me.activeRole === "tester";

  return (
    <div className={css.settings}>
      <h1 className={css.settingsH1}>Settings</h1>

      <SettingsGroup title="Profile">
        <TextSetting id="profile-name" label="Name" value={me.name} required autoComplete="name"
          toPatch={(name) => ({ name: name ?? me.name })} />
        {tester ? (
          <TextSetting id="profile-contact" label="Public handle" placeholder="@handle" value={me.contactHandle}
            hint="Telegram or X. The client sees it next to your video."
            toPatch={(contactHandle) => ({ contactHandle })} />
        ) : null}
      </SettingsGroup>

      {tester ? (
        <SettingsGroup title="Payouts">
          <WalletSetting me={me} />
        </SettingsGroup>
      ) : (
        <SettingsGroup title="Project">
          <TextSetting id="profile-project" label="Project name" placeholder="My shop" value={me.projectName}
            toPatch={(projectName) => ({ projectName })} />
          <TextSetting id="profile-url" label="Main site" hint="Filled in for every new task." type="url"
            inputMode="url" placeholder="https://your-site.com" value={me.projectUrl}
            toPatch={(projectUrl) => ({ projectUrl })} />
        </SettingsGroup>
      )}

      <SettingsGroup title="Interface">
        <ThemeSetting />
      </SettingsGroup>

      <SettingsGroup title="Account">
        <SignInRow me={me} />
      </SettingsGroup>
    </div>
  );
}

/** Saves one field the moment it's committed, Linear-style: no Save buttons, a short "Saved" next to the label. */
function useFieldSave() {
  const backend = useBackend();
  const [status, setStatus] = useState<SaveStatus>({ state: "idle", error: null });
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const save = useCallback(async (patch: () => ProfilePatch | Promise<ProfilePatch>) => {
    window.clearTimeout(timer.current);
    setStatus({ state: "saving", error: null });
    try {
      await backend.updateProfile(await patch());
      setStatus({ state: "saved", error: null });
      timer.current = window.setTimeout(() => setStatus({ state: "idle", error: null }), 2000);
      return true;
    } catch (failure) {
      setStatus({ state: "idle", error: errorMessage(failure) });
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

function ThemeSetting() {
  // Light on the server; the stored choice is read after mount (the page itself is already themed by the layout script).
  const [theme, setTheme] = useState<ThemePref>("light");
  useEffect(() => setTheme(readThemePref()), []);

  return (
    <SettingRow label="Theme" hint="Applies on this device." htmlFor="interface-theme">
      <Dropdown<ThemePref> id="interface-theme" label="Theme" value={theme} options={THEMES}
        onChange={(next) => {
          setTheme(next);
          saveThemePref(next);
        }} />
    </SettingRow>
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
    <SettingRow label="Wallet address" htmlFor="payout-address" status={status}
      hint={current ? (
        <>Task payments go here. <a className={s.textLink} href={celoscanAddressUrl(current)} target="_blank" rel="noreferrer">View on CeloScan</a></>
      ) : "Celo address for task payments. Filled in every time you send a video."}>
      <input id="payout-address" className={cx(s.input, settingInput, s.mono)} value={field.draft} placeholder="0x…"
        autoComplete="off" spellCheck={false} onChange={(event) => field.setDraft(event.target.value)}
        onBlur={field.commit} onKeyDown={field.onKeyDown} />
      <button type="button" className={cx(s.btn, s.btnSmall)} disabled={connecting}
        onClick={connect}>
        Connect
      </button>
    </SettingRow>
  );
}

function SignInRow({ me }: { me: Me }) {
  const backend = useBackend();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = backend.mode === "preview";

  return (
    <SettingRow icon={preview ? <IconUser size={16} /> : PROVIDER[me.authProvider].icon}
      label={preview ? "Sample account" : `Signed in with ${PROVIDER[me.authProvider].name}`}
      hint={error ?? me.email}>
      <button type="button" className={cx(s.btn, s.btnSmall, s.btnDanger)} disabled={pending}
        onClick={() => {
          setPending(true);
          setError(null);
          void backend.signOut().catch((failure) => setError(errorMessage(failure))).finally(() => setPending(false));
        }}>
        <IconSignOut size={15} />
        {preview ? "Exit preview" : "Sign out"}
      </button>
    </SettingRow>
  );
}
