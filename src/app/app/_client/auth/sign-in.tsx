"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { BrandMark, IconGitHub } from "@/components/icons";
import { useAuth } from "@/components/providers/AppProviders";
import { errorMessage } from "../data/format";
import { cx, Field, s } from "../ui/ui";
import css from "./sign-in.module.css";

type Mode = "signin" | "signup" | "reset";

const TITLES: Record<Mode, string> = {
  signin: "Sign in to CorridorQA",
  signup: "Create your account",
  reset: "Reset your password",
};

const FIREBASE_MESSAGES: Record<string, string | null> = {
  "auth/invalid-credential": "Wrong email or password.",
  "auth/wrong-password": "Wrong email or password.",
  "auth/user-not-found": "Wrong email or password.",
  "auth/invalid-email": "Check the email address.",
  "auth/email-already-in-use": "This email already has an account. Sign in instead.",
  "auth/weak-password": "Use at least 6 characters.",
  "auth/too-many-requests": "Too many attempts. Wait a minute and try again.",
  "auth/account-exists-with-different-credential": "This email already signs in another way. Use that method.",
  "auth/unauthorized-domain": "This domain isn’t allowed in the Firebase Auth settings.",
  "auth/popup-closed-by-user": null,
  "auth/cancelled-popup-request": null,
};

function firebaseErrorCode(error: unknown) {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function authMessage(error: unknown) {
  const code = firebaseErrorCode(error);
  if (code && code in FIREBASE_MESSAGES) return FIREBASE_MESSAGES[code];
  return errorMessage(error);
}

export function SignIn({ onPreview }: { onPreview(): void }) {
  const auth = useAuth();
  const ready = auth.isFirebaseConfigured && auth.isConvexConfigured && !auth.firebaseUser;
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function attempt(operation: () => Promise<unknown>) {
    setError(null);
    setPending(true);
    try {
      await operation();
    } catch (failure) {
      setError(authMessage(failure));
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mode === "reset") {
      void attempt(async () => {
        await auth.sendResetEmail(email);
        setSent(true);
      });
    } else {
      void attempt(() => mode === "signin" ? auth.signInWithEmail(email, password) : auth.signUpWithEmail(email, password));
    }
  }

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setSent(false);
  }

  const busy = pending || !ready;

  return (
    <div className={css.auth}>
      <section className={css.authMain}>
        <Link href="/" className={s.brand}>
          <BrandMark size={20} />
          CorridorQA
        </Link>

        <div className={css.authForm}>
          <div>
            <h1 className={css.authTitle}>{TITLES[mode]}</h1>
            <p className={s.lede}>
              Real people in Brazil, Nigeria, Indonesia, Colombia and Argentina test your site on their phones.
            </p>
            {/* Up here so a first-time visitor sees it without scrolling past the whole form on a phone. */}
            {ready ? (
              <p className={css.demoLine}>
                <button type="button" className={s.textLink} onClick={onPreview}>Try the demo, no account</button>
              </p>
            ) : null}
          </div>

          {!ready ? <ConnectionStatus onPreview={onPreview} /> : null}

          <div className={ready ? s.stack : css.disabledBlock} aria-disabled={!ready}>
            {mode !== "reset" ? (
              <>
                <div className={s.stack} style={{ gap: 10 }}>
                  <button type="button" className={cx(s.btn, css.providerBtn)} disabled={busy}
                    onClick={() => void attempt(auth.signInWithGoogle)}>
                    <IconGoogle /> Continue with Google
                  </button>
                  <button type="button" className={cx(s.btn, css.providerBtn)} disabled={busy}
                    onClick={() => void attempt(auth.signInWithGithub)}>
                    <IconGitHub size={18} /> Continue with GitHub
                  </button>
                </div>
                <div className={css.divider}>or with email</div>
              </>
            ) : null}

            <form className={s.stack} style={{ gap: 14 }} onSubmit={submit}>
              <Field label="Email" htmlFor="auth-email">
                <input id="auth-email" className={s.input} type="email" autoComplete="email" required
                  value={email} onChange={(event) => setEmail(event.target.value)} disabled={!ready} />
              </Field>
              {mode !== "reset" ? (
                <Field label="Password" htmlFor="auth-password"
                  hint={mode === "signup" ? "At least 6 characters." : undefined}>
                  <input id="auth-password" className={s.input} type="password" required minLength={6}
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    value={password} onChange={(event) => setPassword(event.target.value)} disabled={!ready} />
                </Field>
              ) : null}
              {error ? <div className={s.formError} role="alert">{error}</div> : null}
              {sent ? <div className={css.formOk} role="status">Check {email} for a reset link.</div> : null}
              <button type="submit" className={cx(s.btn, s.btnPrimary, s.btnBlock)} disabled={busy}>
                {mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : "Send reset link"}
              </button>
            </form>

            <p className={css.authSwitch}>
              {mode === "signin" ? (
                <>
                  <button type="button" className={s.textLink} onClick={() => switchMode("reset")} disabled={!ready}>
                    Forgot password?
                  </button>
                  {" · "}No account?{" "}
                  <button type="button" className={s.textLink} onClick={() => switchMode("signup")} disabled={!ready}>
                    Create one
                  </button>
                </>
              ) : (
                <>
                  {mode === "signup" ? "Already have an account? " : ""}
                  <button type="button" className={s.textLink} onClick={() => switchMode("signin")} disabled={!ready}>
                    {mode === "signup" ? "Sign in" : "Back to sign in"}
                  </button>
                </>
              )}
            </p>
          </div>
        </div>
      </section>

      <ProofAside />
    </div>
  );
}

function ConnectionStatus({ onPreview }: { onPreview(): void }) {
  const auth = useAuth();
  const signedIn = auth.firebaseUser !== null;
  const rows = [
    { name: "Firebase sign-in", ok: auth.isFirebaseConfigured },
    { name: "Convex database", ok: auth.isConvexConfigured },
  ];

  return (
    <div className={css.connection} role="status">
      <div>
        <h2 className={s.h2}>{signedIn ? "Database isn’t connected" : "Sign-in isn’t connected yet"}</h2>
        <p style={{ marginTop: 4 }}>
          {signedIn
            ? `You’re signed in as ${auth.firebaseUser?.email ?? "your account"}, but tasks can’t be saved until the Convex keys are added.`
            : "This copy of CorridorQA has no keys for accounts yet. You can open the client workspace with sample data and try every screen."}
        </p>
      </div>
      <ul className={css.connRows}>
        {rows.map((row) => (
          <li key={row.name}>
            <span>{row.name}</span>
            <strong className={row.ok ? s.tone_ok : s.tone_attention}>{row.ok ? "Connected" : "Keys missing"}</strong>
          </li>
        ))}
      </ul>
      <button type="button" className={cx(s.btn, s.btnPrimary, s.btnBlock)} onClick={onPreview}>
        Open preview workspace
      </button>
      {signedIn ? (
        <button type="button" className={s.textLink} onClick={() => void auth.signOut()}>Sign out</button>
      ) : null}
    </div>
  );
}

function ProofAside() {
  const video = useRef<HTMLVideoElement>(null);

  // The aside is hidden on phones; only start the loop where it is actually visible.
  useEffect(() => {
    const element = video.current;
    const wide = window.matchMedia("(min-width: 761px)").matches;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (element && wide && !calm) void element.play().catch(() => undefined);
  }, []);

  return (
    <aside className={css.authAside} aria-label="Example of a tester's recording">
      <div className={css.authVideo}>
        <video ref={video} src="/preview/feira-boa-checkout.mp4"
          poster="/preview/feira-boa-checkout.jpg" muted loop playsInline preload="none" />
      </div>
      <div className={css.authCaption}>
        <strong>Every task comes back as a screen recording</strong>
        <span className={s.muted}>
          The agent checks the one-time code, the network and the country before you pay.
        </span>
      </div>
    </aside>
  );
}

function IconGoogle() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" aria-hidden>
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z" />
    </svg>
  );
}
