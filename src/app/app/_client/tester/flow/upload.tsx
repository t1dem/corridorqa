"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { isAddress } from "viem";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import { useAuth } from "@/components/providers/AppProviders";
import { connectBrowserWallet } from "@/lib/browser-wallet";
import { getVerifiedSubmissionFields, MAX_VIDEO_BYTES, MAX_VIDEO_DURATION_SEC, MIN_VIDEO_DURATION_SEC, TESTER_VERIFICATION_HEADER, VIDEO_MIME_TYPES } from "@/lib/tester-verification";
import { errorMessage, shortAddress, timeLeft } from "../../data/format";
import { useTesterBackend, type TesterTask } from "../../data/tester-core";
import { IconBack } from "@/components/icons";
import { buttonClass, cx, s } from "../../ui/ui";
import css from "./flow.module.css";
import { verifyPreviewVideo } from "./preview-verification";
import { SendStopped, sendStop, throwIfStopped, UPLOAD_TIMEOUT_MS, VERIFY_TIMEOUT_MS, withEndToEndTimeout } from "./send-control";
import { PREVIEW_INLINE_BYTES, SAMPLE_VIDEO, type HeldClaim, type LastRun, type PickedVideo, type VerifyResponse } from "./shared";

const MAX_VIDEO_MB = Math.round(MAX_VIDEO_BYTES / 1024 / 1024);

function readDuration(url: string) {
  return new Promise<number>((resolve) => {
    const video = document.createElement("video");
    let settled = false;
    const done = (value: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      resolve(value);
    };
    const timer = window.setTimeout(() => done(Number.NaN), 10_000);
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration)) return done(video.duration);
      // WebM from MediaRecorder reports Infinity until the player seeks to the end.
      video.ondurationchange = () => { if (Number.isFinite(video.duration)) done(video.duration); };
      video.currentTime = Number.MAX_SAFE_INTEGER;
    };
    video.onerror = () => done(Number.NaN);
    video.src = url;
  });
}

async function inspectVideo(file: File, sample: boolean): Promise<PickedVideo> {
  if (!VIDEO_MIME_TYPES.has(file.type)) throw new Error("Use an MP4, WebM or MOV video.");
  if (file.size > MAX_VIDEO_BYTES) {
    throw new Error(`This video is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_VIDEO_MB} MB, so record a shorter clip.`);
  }
  const url = URL.createObjectURL(file);
  const duration = await readDuration(url);
  if (!Number.isFinite(duration)) {
    URL.revokeObjectURL(url);
    throw new Error("Couldn’t read the length of this video. Try another file.");
  }
  if (duration < MIN_VIDEO_DURATION_SEC || duration > MAX_VIDEO_DURATION_SEC) {
    URL.revokeObjectURL(url);
    throw new Error(`This video is ${Math.round(duration)} s long. It has to be between 3 and 60 seconds.`);
  }
  return { file, url, duration: Math.round(duration * 100) / 100, sample };
}

function fileSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Read failed."));
    reader.onerror = () => reject(new Error("Couldn’t read the video."));
    reader.readAsDataURL(file);
  });
}

const FIELD_NAMES: Record<string, string> = {
  testerWallet: "Payout wallet",
  testerNotes: "Your note",
  videoDurationSec: "Video length",
};

async function verifyError(response: Response) {
  const body = await response.json().catch(() => null) as { error?: string; issues?: Record<string, string[] | undefined> } | null;
  const issue = Object.entries(body?.issues ?? {}).find(([, messages]) => messages?.length);
  if (issue) return `${FIELD_NAMES[issue[0]] ?? issue[0]}: ${issue[1]?.[0]}`;
  return body?.error ?? `The video check failed (HTTP ${response.status}). Try again.`;
}

type Phase = "idle" | "verifying" | "uploading";

type CachedVerification = {
  claimId: Id<"claims">;
  file: File;
  fileSize: number;
  lastModified: number;
  testerWallet: string;
  testerNotes: string;
  testerHandle: string;
  videoDurationSec: number;
  verification: VerifyResponse;
  verificationToken: string | null;
  videoStorageId?: Id<"_storage">;
};

function cacheMatchesFile(cache: CachedVerification | null, video: PickedVideo, claimId: Id<"claims">) {
  return cache?.claimId === claimId && cache.file === video.file &&
    cache.fileSize === video.file.size && cache.lastModified === video.file.lastModified;
}

function verificationRejected(failure: unknown) {
  return errorMessage(failure).includes("Verify this video for the active claim");
}

/** What the agent looks at while "Checking your video…" runs, so a long wait reads as work, not a hang. */
const CHECKING = ["The code is in the video", "It was recorded on a local network", "The video is new and unedited", "The wallet can be paid"];

/**
 * Step 3: the video, a note, and where to send the money. Wallet and handle are usually known from the
 * profile, so they fold into one line; a guest on a link types them once.
 */
export function UploadStep({ task, claim, now, linkSecret, claimAccessToken, onReservation, onBack, onDone }: {
  task: TesterTask;
  claim: HeldClaim;
  now: number;
  linkSecret?: string;
  claimAccessToken?: string;
  onReservation(preparing: boolean, completionExpiresAt?: number): void;
  onBack(): void;
  onDone(run: LastRun): void;
}) {
  const backend = useTesterBackend();
  const auth = useAuth();
  const me = backend.useMe();
  const [video, setVideo] = useState<PickedVideo | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [notes, setNotes] = useState("");
  const [wallet, setWallet] = useState("");
  const [handle, setHandle] = useState("");
  const [editPayee, setEditPayee] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const filled = useRef(false);
  // Memory-only retry state: the signed verification token must never be written to browser storage.
  const verificationCache = useRef<CachedVerification | null>(null);
  const abort = useRef<AbortController | null>(null);

  // The parent keys this step by claim. Abort at unmount before an old send can update the new flow.
  useLayoutEffect(() => () => {
    abort.current?.abort(new SendStopped("cancel"));
  }, []);

  // Fill wallet and handle from the profile once it loads; never overwrite what the tester typed.
  useEffect(() => {
    if (!me || filled.current) return;
    filled.current = true;
    if (me.payoutAddress) setWallet((current) => current || me.payoutAddress || "");
    const contact = me.contactHandle?.replace(/^@/, "");
    if (contact) setHandle((current) => current || contact);
  }, [me]);

  async function pick(file: File, sample = false) {
    setPickError(null);
    setError(null);
    try {
      const next = await inspectVideo(file, sample);
      if (video) URL.revokeObjectURL(video.url);
      verificationCache.current = null;
      setVideo(next);
    } catch (failure) {
      setPickError(errorMessage(failure));
    }
  }

  async function loadSample() {
    setLoadingSample(true);
    try {
      const response = await fetch(SAMPLE_VIDEO);
      if (!response.ok) throw new Error("The sample recording didn’t load.");
      const blob = await response.blob();
      await pick(new File([blob], "feira-boa-checkout.mp4", { type: "video/mp4" }), true);
    } catch (failure) {
      setPickError(errorMessage(failure));
    } finally {
      setLoadingSample(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!video) {
      setError("Add your screen recording first.");
      return;
    }
    const picked: PickedVideo = video;
    if (abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    try {
      const testerWallet = wallet.trim();
      const testerNotes = notes.trim();
      const testerHandle = handle.trim().replace(/^@/, "");
      if (!isAddress(testerWallet)) throw new Error("Enter your payout wallet: an address that starts with 0x.");
      if (testerNotes.length < 5) throw new Error("Write a short note about what you saw (at least 5 characters).");
      if (testerHandle.length < 2) throw new Error("Enter your handle (at least 2 characters).");

      async function verify(signal: AbortSignal, videoStorageId?: Id<"_storage">) {
        setPhase("verifying");
        throwIfStopped(signal);
        let verification: VerifyResponse;
        let verificationToken: string | null = null;
        if (backend.mode === "live") {
          onReservation(true);
          const headers: Record<string, string> = {};
          if (auth.firebaseUser) headers.Authorization = `Bearer ${await auth.firebaseUser.getIdToken()}`;
          throwIfStopped(signal);
          const claimFields = { missionNonce: claim.nonce, claimId: claim._id, claimAccessToken };
          const reservation = await fetch("/api/tester/verify", {
            method: "PUT",
            body: JSON.stringify(claimFields),
            headers: { ...headers, "Content-Type": "application/json" },
            signal,
          });
          if (!reservation.ok) throw new Error(await verifyError(reservation));
          const { completionExpiresAt } = await reservation.json() as { completionExpiresAt: number };
          throwIfStopped(signal);
          onReservation(false, completionExpiresAt);

          const form = new FormData();
          form.set("video", picked.file);
          form.set("missionNonce", claimFields.missionNonce);
          form.set("testerWallet", testerWallet);
          form.set("testerNotes", testerNotes);
          form.set("videoDurationSec", String(picked.duration));
          form.set("claimId", claimFields.claimId);
          if (claimAccessToken) form.set("claimAccessToken", claimAccessToken);

          const response = await fetch("/api/tester/verify", { method: "POST", body: form, headers, signal });
          if (!response.ok) throw new Error(await verifyError(response));
          verification = await response.json() as VerifyResponse;
          verificationToken = response.headers.get(TESTER_VERIFICATION_HEADER);
          if (!verificationToken) {
            throw new Error("The server checked the video but can’t sign the result (video verification is not configured).");
          }
        } else {
          verification = await verifyPreviewVideo({
            file: picked.file,
            durationSec: picked.duration,
            missionNonce: claim.nonce,
            missionExpiresAt: claim.expiresAt,
            expectedCountryCode: task.targetCountryCode,
            checklistPrompt: task.checklistPrompt,
            testerWallet,
          });
        }
        throwIfStopped(signal);
        const next: CachedVerification = {
          claimId: claim._id,
          file: picked.file,
          fileSize: picked.file.size,
          lastModified: picked.file.lastModified,
          testerWallet,
          testerNotes,
          testerHandle,
          videoDurationSec: picked.duration,
          verification,
          verificationToken,
          videoStorageId,
        };
        verificationCache.current = next;
        return next;
      }

      async function send(cached: CachedVerification, signal: AbortSignal) {
        throwIfStopped(signal);
        const { verification, verificationToken } = cached;
        if (!verification.hygiene.valid) {
          throw new Error(`This payout wallet can’t receive payments: ${verification.hygiene.blockedReason ?? "use your own personal wallet"}.`);
        }

        setPhase("uploading");
        const previewVideoUrl = backend.mode === "live" ? ""
          : picked.sample ? SAMPLE_VIDEO
            : picked.file.size <= PREVIEW_INLINE_BYTES ? await readAsDataUrl(picked.file) : picked.url;
        const fields = getVerifiedSubmissionFields(verification.verdict, verification.fxPreview, verification.ripioUrl);
        throwIfStopped(signal);
        return backend.submitVerified({
          claimId: claim._id,
          linkSecret,
          claimAccessToken,
          testerHandle,
          testerWallet,
          testerNotes,
          videoMimeType: verification.videoMimeType,
          videoSizeBytes: verification.videoSizeBytes,
          videoDurationSec: picked.duration,
          videoSha256: verification.videoSha256,
          countryCode: verification.countryCode ?? undefined,
          asnOrg: verification.asnOrg ?? undefined,
          ...fields,
          verdictChecks: fields.verdictChecks.map(({ id, label, passed, severity, detail }) => ({ id, label, passed, severity, detail })),
          verificationToken: verificationToken ?? "",
          file: picked.file,
          previewVideoUrl,
          signal,
          videoStorageId: cached.videoStorageId,
          onVideoUploaded(storageId) {
            cached.videoStorageId = storageId;
            if (verificationCache.current === cached) verificationCache.current = { ...cached, videoStorageId: storageId };
          },
        });
      }

      const fileCache = cacheMatchesFile(verificationCache.current, picked, claim._id) ? verificationCache.current : null;
      const reusable = fileCache?.testerWallet === testerWallet && fileCache.testerNotes === testerNotes &&
        fileCache.testerHandle === testerHandle && fileCache.videoDurationSec === picked.duration ? fileCache : null;
      let current = reusable ?? await withEndToEndTimeout(
        (signal) => verify(signal, fileCache?.videoStorageId),
        controller,
        VERIFY_TIMEOUT_MS,
      );
      let outcome;
      try {
        outcome = await withEndToEndTimeout((signal) => send(current, signal), controller, UPLOAD_TIMEOUT_MS);
      } catch (failure) {
        if (!reusable || !verificationRejected(failure)) throw failure;
        current = await withEndToEndTimeout(
          (signal) => verify(signal, current.videoStorageId),
          controller,
          VERIFY_TIMEOUT_MS,
        );
        outcome = await withEndToEndTimeout((signal) => send(current, signal), controller, UPLOAD_TIMEOUT_MS);
      }
      throwIfStopped(controller.signal);
      onDone({ verification: current.verification, outcome });
    } catch (failure) {
      const stopped = sendStop(failure, controller.signal);
      if (!stopped) setError(errorMessage(failure));
      else if (stopped.reason === "timeout") setError(stopped.message);
    } finally {
      onReservation(false);
      if (abort.current === controller) abort.current = null;
      setPhase("idle");
    }
  }

  function cancelSend() {
    abort.current?.abort(new SendStopped("cancel"));
  }

  const busy = phase !== "idle";
  const deadline = now < claim.expiresAt ? claim.expiresAt : claim.submissionGraceExpiresAt ?? claim.expiresAt;
  const savedHandle = me?.contactHandle?.trim().replace(/^@/, "") ?? "";
  const known = Boolean(me?.payoutAddress && isAddress(me.payoutAddress)) && savedHandle.length >= 2 && !editPayee;
  const fileInput = (
    <input type="file" accept="video/mp4,video/webm,video/quicktime" className={css.srOnly} disabled={busy}
      onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void pick(file); }} />
  );

  return (
    <form className={css.screen} onSubmit={(event) => void submit(event)}>
      <header className={css.uploadHead}>
        <h1 className={css.stepTitle}>Send your video</h1>
        <p className={css.facts}>
          <span className={cx(deadline - now < 3 * 60_000 && s.tone_attention)}>{timeLeft(deadline, now)} left</span>
          {" · code "}<span className={css.mono}>{claim.nonce}</span>
        </p>
      </header>

      {video ? (
        <div className={css.picked}>
          <video className={css.pickedVideo} src={video.url} controls playsInline muted preload="metadata" />
          <div className={css.pickedInfo}>
            <strong>{video.file.name}</strong>
            <span>{Math.round(video.duration)} s · {fileSize(video.file.size)}</span>
            <label className={buttonClass("secondary", "small", css.fileButton)}>Choose another{fileInput}</label>
          </div>
        </div>
      ) : (
        <div className={css.pick}>
          <label className={buttonClass("primary", "large", css.primary)}>Choose recording{fileInput}</label>
          <span className={css.pickHint}>3 to 60 seconds, up to {MAX_VIDEO_MB} MB.</span>
          {backend.mode === "preview" ? (
            <button type="button" className={buttonClass("quiet", "small")} disabled={loadingSample} onClick={() => void loadSample()}>
              {loadingSample ? "Loading sample…" : "Use sample phone recording"}
            </button>
          ) : null}
        </div>
      )}
      {pickError ? <p className={css.error} role="alert">{pickError}</p> : null}

      <label className={css.field}>
        <span className={css.fieldLabel}>What did you see?</span>
        <textarea className={s.textarea} rows={3} value={notes} disabled={busy}
          placeholder="Pix QR code showed up after Pagar com Pix. A cookie bar covered the button at first."
          onChange={(event) => setNotes(event.target.value)} />
      </label>

      {known ? (
        <p className={css.payee}>
          <span>Paid to <span className={css.mono}>{shortAddress(wallet)}</span> as @{savedHandle}</span>
          <button type="button" className={buttonClass("quiet", "small")} disabled={busy} onClick={() => setEditPayee(true)}>Change</button>
        </p>
      ) : (
        <>
          <label className={css.field}>
            <span className={css.fieldLabel}>Wallet for your {task.corridor} on Celo</span>
            <span className={css.inputRow}>
              <input className={cx(s.input, css.mono)} value={wallet} placeholder="0x…" disabled={busy}
                autoComplete="off" spellCheck={false} onChange={(event) => setWallet(event.target.value)} />
              <button type="button" className={buttonClass("secondary")} disabled={busy} onClick={() => {
                setWalletError(null);
                connectBrowserWallet().then(setWallet, (failure: unknown) => setWalletError(errorMessage(failure)));
              }}>
                Connect
              </button>
            </span>
            {walletError ? <span className={css.error}>{walletError}</span> : null}
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>Your name for the client</span>
            <span className={css.prefixInput}>
              <span aria-hidden>@</span>
              <input className={s.input} value={handle} placeholder="ana.sp" disabled={busy}
                autoComplete="nickname" onChange={(event) => setHandle(event.target.value)} />
            </span>
          </label>
        </>
      )}

      <div className={cx(css.action, css.sticky)}>
        {error ? <p className={css.error} role="alert">{error}</p> : null}
        <button type="submit" className={buttonClass("primary", "large", css.primary)} disabled={busy || !video}>
          {phase === "verifying" ? "Checking your video…" : phase === "uploading" ? "Sending…" : "Send video"}
        </button>
        {busy ? (
          <>
            <div className={css.checking} role="status">
              <span className={css.indeterminate} aria-hidden><span /></span>
              <ul>{CHECKING.map((line) => <li key={line}>{line}</li>)}</ul>
              <span>This can take a few minutes. Keep this page open.</span>
            </div>
            <button type="button" className={buttonClass("quiet", "small", css.back)} onClick={cancelSend}>Cancel</button>
          </>
        ) : (
          <button type="button" className={buttonClass("quiet", "small", cx(css.back, css.backToCode))} onClick={onBack} aria-label="Back to the code">
            <IconBack size={15} strokeWidth={2} /><span className={css.backLabel}>Back to the code</span>
          </button>
        )}
      </div>
    </form>
  );
}
