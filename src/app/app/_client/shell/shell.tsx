"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BrandMark, IconGear, IconPlus, IconSignOut, IconSwap, IconWallet } from "@/components/icons";
import { useAuth } from "@/components/providers/AppProviders";
import { LiveBackendProvider, useBackend, type Me } from "../data/backend";
import { errorMessage } from "../data/format";
import { PreviewBackendProvider } from "../data/preview/provider";
import { clearPreviewData, PREVIEW_FLAG } from "../data/preview/store";
import { SignIn } from "../auth/sign-in";
import { LiveTesterProvider } from "../data/tester-backend";
import { applyTheme, watchSystemTheme } from "./theme";
import { needsDecision } from "../client/tasks";
import { cx, Loading, s, useAction } from "../ui/ui";
import css from "./shell.module.css";

type Role = Me["activeRole"];

export function ClientShell({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const router = useRouter();
  // null until mounted: the preview choice lives in localStorage, which the server can't read.
  const [preview, setPreview] = useState<boolean | null>(null);

  useEffect(() => {
    setPreview(window.localStorage.getItem(PREVIEW_FLAG) === "1");
  }, []);

  // The layout script already set the theme on a full load; this covers client-side arrival from the landing.
  useEffect(() => {
    applyTheme();
    return watchSystemTheme();
  }, []);

  const enterPreview = useCallback(() => {
    window.localStorage.setItem(PREVIEW_FLAG, "1");
    setPreview(true);
  }, []);

  const exitPreview = useCallback(() => {
    window.localStorage.removeItem(PREVIEW_FLAG);
    clearPreviewData();
    setPreview(false);
    router.push("/app");
  }, [router]);

  let content: ReactNode;
  if (preview === null || (!preview && auth.loading)) {
    content = <Loading />;
  } else if (preview) {
    content = (
      <PreviewBackendProvider onExit={exitPreview}>
        <Workspace onExitPreview={exitPreview}>{children}</Workspace>
      </PreviewBackendProvider>
    );
  } else if (!auth.firebaseUser || !auth.isConvexConfigured) {
    content = <SignIn onPreview={enterPreview} />;
  } else if (auth.error) {
    content = <WorkspaceError message={errorMessage(auth.error)} onSignOut={() => void auth.signOut()} />;
  } else {
    content = (
      <LiveBackendProvider>
        <LiveTesterProvider>
          <Workspace>{children}</Workspace>
        </LiveTesterProvider>
      </LiveBackendProvider>
    );
  }

  return <div className={s.root}>{content}</div>;
}

function WorkspaceError({ message, onSignOut }: { message: string; onSignOut(): void }) {
  return (
    <main className={s.main}>
      <div className={cx(s.card, s.cardPad, s.stack)} style={{ maxWidth: 520, margin: "10vh auto 0" }}>
        <h1 className={s.h2}>Your workspace didn’t open</h1>
        <p className={s.muted}>{message}</p>
        <div className={s.formActions}>
          <button type="button" className={cx(s.btn, s.btnPrimary)} onClick={() => window.location.reload()}>
            Try again
          </button>
          <button type="button" className={s.btn} onClick={onSignOut}>Sign out</button>
        </div>
      </div>
    </main>
  );
}

const NAV: Record<Role, { href: string; label: string; icon: ReactNode }[]> = {
  client: [
    { href: "/app", label: "Tasks", icon: <IconList /> },
    { href: "/app/wallet", label: "Wallet", icon: <IconWallet size={16} /> },
  ],
  tester: [
    { href: "/app/tester", label: "Find tasks", icon: <IconSearch /> },
    { href: "/app/tester/work", label: "My work", icon: <IconList /> },
  ],
};

export const ROLE_HOME: Record<Role, string> = { client: "/app", tester: "/app/tester" };

function isActive(pathname: string, href: string) {
  if (href === "/app") return pathname === "/app" || pathname.startsWith("/app/tasks") || pathname === "/app/new";
  if (href === "/app/tester") return pathname === "/app/tester" || pathname.startsWith("/app/tester/tasks");
  return pathname.startsWith(href);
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

/**
 * Account menu: who is signed in, the rarely used role switch, settings and sign out.
 */
function AccountMenu({ me, onExitPreview }: { me: Me; onExitPreview?: () => void }) {
  const backend = useBackend();
  const pathname = usePathname();
  const { switchRole, pending, error } = useSwitchRole();
  const signOut = useAction();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const other: Role = me.activeRole === "client" ? "tester" : "client";
  const avatar = me.avatarUrl ? <img src={me.avatarUrl} alt="" /> : me.name.slice(0, 1).toUpperCase();

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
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
      <button type="button" className={css.avatarButton} aria-haspopup="menu"
        aria-expanded={open} aria-label="Account" onClick={() => setOpen((value) => !value)}>
        <span className={css.avatar} aria-hidden>{avatar}</span>
      </button>
      {open ? (
        <div className={css.menu} role="menu">
          <div className={css.menuWho}>
            <strong>{me.name}</strong>
            <span>{me.email}</span>
          </div>
          <div className={css.menuSep} />
          <Link href="/app/profile" role="menuitem" className={css.menuItem}>
            <IconGear size={16} />Settings
          </Link>
          <button type="button" role="menuitem" className={css.menuItem} disabled={pending}
            onClick={() => switchRole(other)}>
            <IconSwap size={16} />{other === "tester" ? "Switch to tester" : "Switch to client"}
          </button>
          <div className={css.menuSep} />
          <button type="button" role="menuitem" className={cx(css.menuItem, css.menuItemDanger)} disabled={signOut.pending}
            onClick={() => onExitPreview ? onExitPreview() : void signOut.run(() => backend.signOut())}>
            <IconSignOut size={16} />{onExitPreview ? "Exit preview" : "Sign out"}
          </button>
          {error || signOut.error ? <div className={css.menuError} role="alert">{error ?? signOut.error}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

function Workspace({ children, onExitPreview }: { children: ReactNode; onExitPreview?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const backend = useBackend();
  const policy = backend.usePolicy();
  const me = backend.useMe();
  const role: Role = me?.activeRole ?? "client";
  const nav = NAV[role];

  // The task list is the client's home; a tester who lands on /app goes to their own home instead.
  useEffect(() => {
    if (role === "tester" && pathname === "/app") router.replace(ROLE_HOME.tester);
  }, [pathname, role, router]);

  const tasks = backend.useTasks();
  const waiting = role === "client" ? tasks?.filter(needsDecision).length ?? 0 : 0;
  const paused = role === "client" && policy?.paused && !pathname.startsWith("/app/wallet");

  const badge = (href: string) => href === "/app" && waiting > 0
    ? <span className={css.navCount} aria-label={`${waiting} waiting for you`}>{waiting}</span>
    : null;

  return (
    <div className={css.app}>
      <header className={css.top}>
        <div className={css.topInner}>
          <Link href={ROLE_HOME[role]} className={css.brand}>
            <BrandMark size={18} />
            <span>CorridorQA</span>
          </Link>
          <nav className={css.nav} aria-label="Workspace">
            {nav.map((item) => (
              <Link key={item.href} href={item.href}
                className={cx(css.navLink, isActive(pathname, item.href) && css.navLinkActive)}
                aria-current={isActive(pathname, item.href) ? "page" : undefined}>
                {item.label}
                {badge(item.href)}
              </Link>
            ))}
          </nav>
          <div className={css.topEnd}>
            {onExitPreview ? (
              <button type="button" className={css.previewChip} onClick={onExitPreview}
                title={role === "tester" ? "Sample data. You play both sides." : "Sample data. Nothing leaves this browser."}>
                Preview<span aria-hidden>·</span><u>Exit</u>
              </button>
            ) : null}
            {role === "client" && pathname !== "/app/new" ? (
              <Link href="/app/new" className={cx(s.btn, s.btnPrimary, css.newTask)} aria-label="New task">
                <IconPlus size={15} strokeWidth={2.2} />
                <span>New task</span>
              </Link>
            ) : null}
            {me ? <AccountMenu me={me} onExitPreview={onExitPreview} /> : null}
          </div>
        </div>
      </header>

      {paused ? (
        <div className={css.pausedBar} role="status">
          <span><strong>Spending is paused.</strong> Testers can’t take your tasks until you resume.</span>
          <Link href="/app/wallet" className={s.textLink}>Resume in Wallet</Link>
        </div>
      ) : null}

      <main className={s.main}>{children}</main>

      <nav className={css.tabbar} aria-label="Workspace">
        {nav.map((item) => (
          <Link key={item.href} href={item.href}
            className={cx(css.tab, isActive(pathname, item.href) && css.tabActive)}
            aria-current={isActive(pathname, item.href) ? "page" : undefined}>
            <span className={css.tabIcon}>{item.icon}{badge(item.href)}</span>
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

function IconList() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <path d="M9 6.5h10.5M9 12h10.5M9 17.5h10.5" />
      <path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" strokeWidth={2.6} />
    </svg>
  );
}

function IconSearch() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <circle cx="10.75" cy="10.75" r="6" />
      <path d="m15.5 15.5 4 4" />
    </svg>
  );
}
