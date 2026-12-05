"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BrandMark, IconContrast, IconGear, IconMonitor, IconMoon, IconPlus, IconSignOut, IconSun, IconSwap, IconWallet } from "@/components/icons";
import { useAuth } from "@/components/providers/AppProviders";
import { usePreviewMode } from "@/components/providers/PreviewProvider";
import { readSignedInHint } from "@/components/providers/signed-in-hint";
import { useBackend, type Me } from "../data/backend-core";
import { errorMessage } from "../data/format";
import { NetworkProvider, PendingProvider } from "../data/pending";
import { retryPreviewLoad, usePreviewBackendProvider } from "../data/preview/lazy";
import WorkspaceErrorState from "../../error";
import { SignIn } from "../auth/sign-in";
import { useTesterBackend } from "../data/tester-core";
import { useLiveProviders } from "../data/live-providers-loader";
import { applyTheme, watchSystemTheme } from "./theme";
import { THEMES, useThemePref } from "./theme-pref";
import { Email } from "../ui/private-email";
import { needsYou } from "../client/checks-model";
import { ToastProvider } from "../ui/toast";
import { buttonClass, cx, PageState, s, useAction } from "../ui/ui";
import { validTaskLinkReturn } from "./return-path";
import css from "./shell.module.css";

type Role = Me["activeRole"];

const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function SignInReturn({ active }: { active: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = validTaskLinkReturn(searchParams.get("next"));

  useEffect(() => {
    if (active && next) router.replace(next);
  }, [active, next, router]);
  return null;
}

/**
 * The workspace frame. It renders on the server with the bar, tabs and the page's skeleton, and never waits
 * for localStorage or auth: until the mode is known, screens get a backend whose queries are still loading.
 */
export function ClientShell({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const router = useRouter();
  const { preview, enterPreview, exitPreview: leavePreview } = usePreviewMode();
  const { Provider: PreviewBackendProvider, error: previewError } = usePreviewBackendProvider(preview === true);
  const needsLiveWorkspace = preview === false && auth.firebaseUser !== null && auth.isConvexConfigured;
  const liveProviders = useLiveProviders(needsLiveWorkspace);
  // Read before paint, like the preview flag, so a signed-out visitor goes straight to sign-in.
  const [wasSignedIn, setWasSignedIn] = useState<boolean | null>(null);
  useClientLayoutEffect(() => setWasSignedIn(readSignedInHint()), []);

  // The layout script already set the theme on a full load; this covers client-side arrival from the landing.
  useEffect(() => {
    applyTheme();
    return watchSystemTheme();
  }, []);

  const exitPreview = useCallback(() => {
    leavePreview();
    // The demo chunk may be the thing that failed to load; leaving must not depend on it.
    void import("../data/preview/store").then(({ clearPreviewData }) => clearPreviewData()).catch(() => undefined);
    // A real task link sent the visitor here to sign in; keep that destination through the exit.
    const next = validTaskLinkReturn(new URLSearchParams(window.location.search).get("next"));
    router.push(next ? `/app?next=${encodeURIComponent(next)}` : "/app");
  }, [leavePreview, router]);

  let content: ReactNode;
  if (preview === false && auth.loading && wasSignedIn === false && !auth.firebaseUser) {
    content = <SignIn onPreview={enterPreview} />;
  } else if (preview === null || (!preview && auth.loading)) {
    // Hidden by the layout script until hydration if this browser wasn't signed in (html[data-signed-out]).
    content = <div className={css.authPending}><PendingProvider><Workspace>{children}</Workspace></PendingProvider></div>;
  } else if (previewError) {
    content = <WorkspaceErrorState error={previewError} retry={retryPreviewLoad} exitPreview={exitPreview} />;
  } else if (preview) {
    content = PreviewBackendProvider ? (
      <PreviewBackendProvider onExit={exitPreview}>
        <Workspace onExitPreview={exitPreview}>{children}</Workspace>
      </PreviewBackendProvider>
    ) : <PendingProvider><Workspace>{children}</Workspace></PendingProvider>;
  } else if (!auth.firebaseUser || !auth.isConvexConfigured) {
    content = <SignIn onPreview={enterPreview} />;
  } else if (auth.error ?? liveProviders?.error) {
    const failure = auth.error ?? liveProviders?.error;
    content = <WorkspaceError message={errorMessage(failure)} onSignOut={() => void auth.signOut()} />;
  } else if (!liveProviders?.value) {
    content = <PendingProvider><Workspace>{children}</Workspace></PendingProvider>;
  } else {
    const Providers = liveProviders.value.LiveWorkspaceProviders;
    content = <Providers><LiveWorkspace>{children}</LiveWorkspace></Providers>;
  }

  return (
    <div className={s.root}>
      <Suspense fallback={null}>
        <SignInReturn active={preview === false && auth.firebaseUser !== null} />
      </Suspense>
      <ToastProvider>{content}</ToastProvider>
    </div>
  );
}

/** The shell's own auth can't see the Convex session or the profile, so a signed-in workspace waits for both in here. */
function LiveWorkspace({ children }: { children: ReactNode }) {
  const auth = useAuth();
  if (auth.error) return <WorkspaceError message={errorMessage(auth.error)} onSignOut={() => void auth.signOut()} />;
  if (auth.loading) return <PendingProvider><Workspace>{children}</Workspace></PendingProvider>;
  return <Workspace>{children}</Workspace>;
}

function WorkspaceError({ message, onSignOut }: { message: string; onSignOut(): void }) {
  return (
    <main className={s.main}>
      <PageState title="Your workspace didn’t open" actions={(
        <>
          <button type="button" className={buttonClass("primary")} onClick={() => window.location.reload()}>Try again</button>
          <button type="button" className={buttonClass()} onClick={onSignOut}>Sign out</button>
        </>
      )}>
        {message}
      </PageState>
    </main>
  );
}

const THEME_ICON = { dark: IconMoon, light: IconSun, system: IconMonitor };

const NAV: Record<Role, { href: string; label: string; icon: ReactNode }[]> = {
  // Balance is an icon beside the avatar, not a tab: it's visited rarely, and Checks is where the work is.
  client: [
    { href: "/app", label: "Checks", icon: <IconGrid /> },
  ],
  tester: [
    { href: "/app/tester", label: "Tasks", icon: <IconSearch /> },
    { href: "/app/tester/work", label: "Earnings", icon: <IconList /> },
  ],
};

// Phones have no room for Balance beside the avatar, so there it becomes the second tab.
const TABS: Record<Role, { href: string; label: string; icon: ReactNode }[]> = {
  client: [...NAV.client, { href: "/app/wallet", label: "Balance", icon: <IconWallet size={20} /> }],
  tester: NAV.tester,
};

export const ROLE_HOME: Record<Role, string> = { client: "/app", tester: "/app/tester" };

function isActive(pathname: string, href: string) {
  if (href === "/app") return pathname === "/app" || pathname.startsWith("/app/tasks") || pathname === "/app/new";
  if (href === "/app/tester") return pathname === "/app/tester" || pathname.startsWith("/app/tester/tasks");
  return pathname.startsWith(href);
}

/** Routes decide the side, so the server renders the right tabs; only the shared Settings page asks the profile. */
function roleFor(pathname: string, me: Me | null | undefined): Role {
  if (pathname.startsWith("/app/tester")) return "tester";
  if (pathname === "/app/profile") return me?.activeRole ?? "client";
  return "client";
}

/** Switching role saves it on the profile and lands on that side's home screen. */
export function useSwitchRole() {
  const backend = useBackend();
  const router = useRouter();
  const action = useAction();
  const switchRole = useCallback((role: Role) => void action.run(async () => {
    await backend.updateProfile({ activeRole: role });
    router.push(ROLE_HOME[role]);
  }), [action, backend, router]);
  return { ...action, switchRole };
}

/** Account menu: who is signed in, the rarely used role switch, settings and sign out. */
function AccountMenu({ me, role, onExitPreview }: { me: Me; role: Role; onExitPreview?: () => void }) {
  const backend = useBackend();
  const pathname = usePathname();
  const { switchRole, pending, error } = useSwitchRole();
  const signOut = useAction();
  const [open, setOpen] = useState(false);
  const [theme, chooseTheme] = useThemePref();
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const other: Role = role === "client" ? "tester" : "client";
  const avatar = me.avatarUrl ? <img src={me.avatarUrl} alt="" referrerPolicy="no-referrer" /> : me.name.slice(0, 1).toUpperCase();

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
    function onPointer(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        button.current?.focus();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
      const index = items.indexOf(document.activeElement as HTMLElement);
      items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className={css.accountMenu} ref={ref}>
      <button ref={button} type="button" className={css.avatarButton} aria-haspopup="menu"
        aria-expanded={open} aria-label="Account" onClick={() => setOpen((value) => !value)}>
        <span className={css.avatar} aria-hidden>{avatar}</span>
      </button>
      {open ? (
        <div className={css.menu} role="menu">
          <div className={css.menuWho}>
            <strong>{me.name}</strong>
            <Email value={me.email} />
          </div>
          <div className={css.menuSep} />
          <Link href="/app/profile" role="menuitem" className={css.menuItem}>
            <IconGear size={16} />Settings
          </Link>
          <button type="button" role="menuitem" className={css.menuItem} disabled={pending}
            onClick={() => switchRole(other)}>
            <IconSwap size={16} />{other === "tester" ? "Switch to tester" : "Switch to client"}
          </button>
          <div className={css.menuTheme} role="group" aria-label="Theme">
            <span className={css.menuThemeLabel}><IconContrast size={16} />Theme</span>
            <span className={css.menuThemeOptions}
              style={{ "--i": Math.max(0, THEMES.findIndex((option) => option.value === theme)) } as CSSProperties}>
              <span className={css.menuThemeThumb} aria-hidden />
              {THEMES.map((option) => {
                const Icon = THEME_ICON[option.value];
                return (
                  <button key={option.value} type="button" role="menuitemradio" aria-checked={theme === option.value}
                    aria-label={option.label} title={option.label}
                    className={cx(css.menuThemeOption, theme === option.value && css.menuThemeOn)}
                    onClick={() => chooseTheme(option.value)}>
                    <Icon size={15} />
                  </button>
                );
              })}
            </span>
          </div>
          <div className={css.menuSep} />
          <button type="button" role="menuitem" className={cx(css.menuItem, css.menuItemDanger)} disabled={signOut.pending}
            onClick={() => onExitPreview ? onExitPreview() : void signOut.run(() => backend.signOut())}>
            <IconSignOut size={16} />{onExitPreview ? "Exit demo" : "Sign out"}
          </button>
          {error || signOut.error ? <div className={css.menuError} role="alert">{error ?? signOut.error}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Runs the tester's network check once for every tester screen. */
function TesterNetwork({ children }: { children: ReactNode }) {
  const network = useTesterBackend().useNetwork();
  return <NetworkProvider value={network}>{children}</NetworkProvider>;
}

function Workspace({ children, onExitPreview }: { children: ReactNode; onExitPreview?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const backend = useBackend();
  // Subscribed here, once, so the lists and pages below read data that is already loaded.
  const me = backend.useMe();
  const tasks = backend.useTasks();
  const policy = backend.usePolicy();
  const role = roleFor(pathname, me);
  const nav = NAV[role];
  const tabs = TABS[role];

  // The checks list is the client's home; a tester who lands on /app goes to their own home instead.
  // A sign-in that came from a task link goes back there (SignInReturn), not to the tester home.
  useEffect(() => {
    if (me?.activeRole !== "tester" || pathname !== "/app") return;
    if (validTaskLinkReturn(new URLSearchParams(window.location.search).get("next"))) return;
    router.replace(ROLE_HOME.tester);
  }, [me?.activeRole, pathname, router]);

  const waiting = role === "client" && me ? tasks?.filter((task) => task.ownerId === me._id && needsYou(task)).length ?? 0 : 0;
  const previewHint = role === "tester" ? "Sample data. You play both sides." : "Sample data. Nothing leaves this browser.";
  const paused = role === "client" && policy?.paused && !pathname.startsWith("/app/wallet");

  const count = (href: string) => href === "/app" && waiting > 0
    ? <span className={css.navCount} aria-label={`${waiting} need your decision`}>{waiting}</span>
    : null;

  const main = <main className={s.main}>{children}</main>;
  // Pages one level down have a back link; on phones they drop the tab bar so only their own action bar sticks.
  const detail = /^\/app\/(tasks|tester\/tasks)\/|^\/app\/new$/.test(pathname);

  return (
    <div className={cx(css.app, detail && css.detail)}>
      <header className={css.top}>
        <div className={css.topInner}>
          <Link href={ROLE_HOME[role]} className={css.brand} aria-label="CorridorQA">
            <BrandMark size={18} />
            <span>CorridorQA</span>
          </Link>
          {/* Phones get a plain note by the logo: Exit lives in the account menu, so nothing here can wipe the demo. */}
          {onExitPreview ? <span className={css.previewLabel} title={previewHint}>Demo</span> : null}
          <nav className={css.nav} aria-label="Workspace">
            {nav.map((item) => (
              <Link key={item.href} href={item.href}
                className={cx(css.navLink, isActive(pathname, item.href) && css.navLinkActive)}
                aria-current={isActive(pathname, item.href) ? "page" : undefined}>
                {item.label}
                {count(item.href)}
              </Link>
            ))}
          </nav>
          <div className={css.topEnd}>
            {onExitPreview ? (
              <>
                <button type="button" className={`${css.previewChip} ${css.previewButton}`} onClick={onExitPreview}
                  title={previewHint}>
                  Demo<span className={css.previewExit}><span aria-hidden>·</span><u>Exit</u></span>
                </button>
              </>
            ) : null}
            {role === "client" && pathname !== "/app/new" ? (
              <Link href="/app/new" className={buttonClass("primary", "medium", css.newCheck)} aria-label="New check">
                <IconPlus size={15} strokeWidth={2.25} />
                <span>New check</span>
              </Link>
            ) : null}
            {role === "client" ? (
              <Link href="/app/wallet" className={cx(css.iconLink, css.walletLink, pathname.startsWith("/app/wallet") && css.iconLinkActive)}
                aria-label="Balance" title="Balance" aria-current={pathname.startsWith("/app/wallet") ? "page" : undefined}>
                <IconWallet size={18} />
              </Link>
            ) : null}
            {me ? <AccountMenu me={me} role={role} onExitPreview={onExitPreview} />
              : <span className={css.avatarButton} aria-hidden><span className={css.avatar} /></span>}
          </div>
        </div>
      </header>

      {paused ? (
        <div className={css.pausedBar} role="status">
          <span><strong>Spending is paused.</strong> Testers can’t take your checks until you resume.</span>
          <Link href="/app/wallet" className={s.textLink}>Resume in Balance</Link>
        </div>
      ) : null}

      {pathname.startsWith("/app/tester") ? <TesterNetwork>{main}</TesterNetwork> : main}

      <nav className={css.tabbar} aria-label="Workspace">
        {tabs.map((item) => (
          <Link key={item.href} href={item.href}
            className={cx(css.tab, isActive(pathname, item.href) && css.tabActive)}
            aria-current={isActive(pathname, item.href) ? "page" : undefined}>
            <span className={css.tabIcon}>{item.icon}{count(item.href)}</span>
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

function IconGrid() {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" aria-hidden>
      <rect x="4" y="4" width="6.5" height="9" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6" rx="1.5" />
      <rect x="4" y="16" width="6.5" height="4" rx="1.5" />
      <rect x="13.5" y="13" width="6.5" height="7" rx="1.5" />
    </svg>
  );
}

function IconList() {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <path d="M9 6.5h10.5M9 12h10.5M9 17.5h10.5" />
      <path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" strokeWidth={2.6} />
    </svg>
  );
}

function IconSearch() {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <circle cx="10.75" cy="10.75" r="6" />
      <path d="m15.5 15.5 4 4" />
    </svg>
  );
}
