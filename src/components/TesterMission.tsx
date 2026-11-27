"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { BrandMark, IconCheck, IconCopy, IconExternal, IconFail, IconWarn } from "./icons";
import { MARKETS, formatLocal, missionShortTitle, shortAddr, stepsFor, type GeoQaMission, type SubmissionRecord, type TextilePreviewQuote } from "./model";
import { useCopy } from "./workspace/ui";

interface MissionResponse {
  mission?: GeoQaMission;
  fxPreview?: TextilePreviewQuote | null;
  error?: string;
}

interface VerifyResponse {
  submission?: SubmissionRecord;
  fxPreview?: TextilePreviewQuote | null;
  error?: string;
}

const MAX_RAW_BYTES = 2.8 * 1024 * 1024;

/** Phone screenshots can be large; anything over 2.8 MB is re-encoded as JPEG (max 1800 px) to fit the API limit. */
async function prepareImage(file: File): Promise<{ base64: string; mime: string }> {
  let blob: Blob = file;
  let mime = file.type || "image/png";
  if (file.size > MAX_RAW_BYTES) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not compress the screenshot."))), "image/jpeg", 0.82),
    );
    mime = "image/jpeg";
  }
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read the screenshot."));
    reader.readAsDataURL(blob);
  });
  return { base64, mime };
}

function plainPrompt(text: string) {
  return text.replace(/the mission nonce|the one-time nonce|mission nonce|nonce/gi, "the one-time code");
}

export function TesterMission({ id }: { id: string }) {
  const [data, setData] = useState<MissionResponse | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [wallet, setWallet] = useState("");
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VerifyResponse | null>(null);
  const [drag, setDrag] = useState(false);
  const { copied, copy } = useCopy();
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch(`/api/missions/${encodeURIComponent(id)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: MissionResponse) => setData(j))
      .catch(() => setData({ error: "network" }));
  }, [id]);

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const mission = data?.mission;
  const market = mission ? MARKETS[mission.corridor] : null;
  const local = data?.fxPreview?.buyAmountHuman ? formatLocal(data.fxPreview.buyAmountHuman) : null;
  const walletOk = /^0x[a-fA-F0-9]{40}$/.test(wallet.trim());
  const canSend = Boolean(file) && note.trim().length >= 5 && walletOk && handle.trim().length >= 2 && !busy;

  function pick(f?: File | null) {
    if (f && f.type.startsWith("image/")) {
      setFile(f);
      setError(null);
    } else if (f) setError("That file isn't an image. Pick a screenshot.");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!mission || !file || !canSend) return;
    setBusy(true);
    setError(null);
    try {
      const { base64, mime } = await prepareImage(file);
      const res = await fetch("/api/submissions/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          missionId: mission.id,
          testerHandle: handle.trim(),
          testerWallet: wallet.trim(),
          testerNotes: note.trim(),
          proofImageBase64: base64,
          proofMimeType: mime,
        }),
      });
      const json = (await res.json()) as VerifyResponse;
      if (!json.submission) {
        setError(json.error?.startsWith("[") ? "Check your wallet address and note, then send again." : (json.error ?? "Something went wrong. Try again."));
      } else {
        setResult(json);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const head = (
    <header className="tester-top">
      <Link href="/" className="brand">
        <BrandMark size={16} /> CorridorQA
      </Link>
    </header>
  );

  if (!data) {
    return (
      <div className="tester">
        {head}
        <div className="tester-card">
          <span className="skeleton" style={{ width: "60%", height: 22 }} />
          <span className="skeleton" style={{ width: "90%", marginTop: 14 }} />
          <span className="skeleton" style={{ width: "70%", marginTop: 8 }} />
        </div>
      </div>
    );
  }

  if (!mission || !market) {
    return (
      <div className="tester">
        {head}
        <div className="tester-done">
          <IconWarn size={28} className="tone-warn" />
          <h1>This link doesn&apos;t work anymore</h1>
          <p className="muted">The check was removed or the link is mistyped. Ask the person who sent it for a new one.</p>
        </div>
      </div>
    );
  }

  const host = (() => {
    try {
      return new URL(mission.targetUrl).hostname.replace(/^www\./, "");
    } catch {
      return mission.targetUrl;
    }
  })();

  if (result?.submission) {
    const sub = result.submission;
    const ok = sub.verdict.approved && sub.policyAllowed;
    const review = !ok && sub.verdict.decision === "NEEDS_HUMAN_REVIEW";
    const amount = result.fxPreview?.buyAmountHuman ? formatLocal(result.fxPreview.buyAmountHuman) : local;
    const steps = stepsFor(sub, mission.nonce, market, mission.rewardUsdt, amount ?? "—");
    const reason = steps.find((s) => s.state === "fail" || s.state === "warn");
    return (
      <div className="tester">
        {head}
        <div className="tester-done">
          {ok ? <IconCheck size={30} className="tone-ok done-icon" /> : review ? <IconWarn size={30} className="tone-warn" /> : <IconFail size={30} className="tone-bad" />}
          <h1>{ok ? "Thanks, your check is verified" : review ? "Thanks, a person will take a look" : "We couldn't accept this one"}</h1>
          <p className="muted">
            {ok
              ? `About ${amount ?? ""} ${market.symbol} is queued for ${shortAddr(sub.testerWallet)}. It arrives in one transaction on Celo.`
              : review
                ? `${reason?.label ?? "Something needs a second look"}. You'll be paid if it checks out.`
                : `${reason?.label ?? "The check didn't pass"}. Nothing was paid.`}
          </p>
          <div className="tester-actions">
            {ok && sub.ripioUrl && (
              <a className="btn btn-white btn-lg" href={sub.ripioUrl} target="_blank" rel="noreferrer">
                Cash out with Ripio <IconExternal size={14} />
              </a>
            )}
            {!ok && (
              <button
                type="button"
                className="btn btn-white btn-lg"
                onClick={() => {
                  setResult(null);
                  setFile(null);
                }}
              >
                Try again
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="tester">
      {head}

      <section className="tester-intro">
        <p className="tester-where">
          {market.city}, {market.country}
        </p>
        <h1>{missionShortTitle(mission.title)}</h1>
        <p className="muted">{plainPrompt(mission.checklistPrompt)}</p>
        <a className="btn btn-quiet" href={mission.targetUrl} target="_blank" rel="noreferrer">
          Open {host} <IconExternal size={13} />
        </a>
      </section>

      <section className="tester-card tester-pay">
        <div>
          <span className="muted">You get</span>
          <strong className="num">
            {local ? `~${local} ${market.symbol}` : `$${mission.rewardUsdt} in ${market.symbol}`}
          </strong>
          <span className="muted num">${mission.rewardUsdt} USD₮, paid to your Celo wallet</span>
        </div>
      </section>

      <section className="tester-card">
        <span className="muted">Your one-time code</span>
        <div className="code-row">
          <code>{mission.nonce}</code>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => copy(mission.nonce)}>
            {copied ? <IconCheck size={14} className="tone-ok" /> : <IconCopy size={14} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <p className="muted small">Type it into the site&apos;s search or coupon box so it&apos;s visible in your screenshot.</p>
      </section>

      <form className="tester-form" onSubmit={submit}>
        <label
          className={`drop${drag ? " drag" : ""}${preview ? " has-file" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            pick(e.dataTransfer.files?.[0]);
          }}
        >
          <input ref={fileInput} type="file" accept="image/*" onChange={(e) => pick(e.target.files?.[0])} />
          {preview ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={preview} alt="Your screenshot" />
              <span className="drop-change">Change screenshot</span>
            </>
          ) : (
            <>
              <b>1. Add your screenshot</b>
              <span className="muted">Tap to pick it from your phone, with the code visible</span>
            </>
          )}
        </label>

        <label className="field">
          <span>2. What did you see?</span>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="The total shows R$ NaN after I pick Pix, and the pay button does nothing." />
        </label>

        <div className="field">
          <span>3. Where should we pay you?</span>
          <div className="pair">
            <input value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="Celo wallet 0x…" inputMode="text" autoComplete="off" spellCheck={false} aria-label="Celo wallet address" />
            <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="Your name or @handle" aria-label="Your name or handle" />
          </div>
          {wallet && !walletOk && <span className="field-error">That doesn&apos;t look like a wallet address (0x + 40 characters).</span>}
        </div>

        {error && <p className="form-error">{error}</p>}

        <button type="submit" className="btn btn-blue btn-lg btn-block" disabled={!canSend}>
          {busy ? "Checking your screenshot…" : "Send my check"}
        </button>
        <p className="muted small center">Checks take a few seconds. You&apos;ll see the result right here.</p>
      </form>
    </div>
  );
}
