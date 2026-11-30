"use client";

import { useCallback, useEffect, useRef, useState, ViewTransition, type KeyboardEvent, type PointerEvent } from "react";
import { Button, cx, s } from "./ui";
import css from "./video.module.css";

export function timecode(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * The still of a recording. A visible card without a poster shows the first video frame.
 * Playback only starts when the card is hovered.
 */
export function VideoPoster({ poster, src, active, className }: {
  poster?: string | null;
  src?: string | null;
  active?: boolean;
  className?: string;
}) {
  const frame = useRef<HTMLSpanElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!src || !frame.current) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [src]);

  const showVideo = Boolean(src && visible && (active || !poster));
  useEffect(() => {
    if (!active || !showVideo) setReady(false);
    const element = video.current;
    if (!showVideo || !element) return;
    if (active) void element.play().catch(() => {});
    else {
      element.pause();
      if (element.readyState) element.currentTime = 0;
    }
  }, [active, showVideo, src]);

  return (
    <span className={cx(css.poster, className)} ref={frame}>
      {poster ? <img src={poster} alt="" loading="lazy" decoding="async" draggable={false} /> : null}
      {showVideo && src ? (
        <video ref={video} className={cx(css.posterVideo, (ready || !poster) && css.posterVideoReady)}
          src={src} poster={poster ?? undefined} muted loop playsInline preload="metadata"
          onPlaying={() => setReady(true)} aria-hidden />
      ) : null}
    </span>
  );
}

/** Playback state for one <video>, shared by the player and the step timeline that seeks it. */
export function usePlayer(fallbackDuration = 0, resetKey?: unknown) {
  const ref = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(fallbackDuration);
  const [playing, setPlaying] = useState(false);
  const [playedKey, setPlayedKey] = useState(resetKey);

  if (playedKey !== resetKey) {
    setPlayedKey(resetKey);
    setTime(0);
    setDuration(fallbackDuration);
    setPlaying(false);
  }

  // timeupdate fires only ~4 times a second; while playing, follow the frame clock so the track and the
  // highlighted step move smoothly.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const video = ref.current;
      if (video) setTime(video.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const seek = useCallback((seconds: number, play = false) => {
    const video = ref.current;
    if (!video) return;
    const end = Number.isFinite(video.duration) ? video.duration : duration;
    const next = Math.min(Math.max(0, seconds), end || seconds);
    video.currentTime = next;
    setTime(next);
    if (play && video.paused) void video.play().catch(() => {});
  }, [duration]);

  const toggle = useCallback(() => {
    const video = ref.current;
    if (!video) return;
    if (video.ended) video.currentTime = 0;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  }, []);

  const syncDuration = useCallback(() => {
    const video = ref.current;
    if (video && Number.isFinite(video.duration) && video.duration > 0) setDuration(video.duration);
  }, []);

  // The metadata can arrive before React attaches its listener (a cached file, a page that was server-rendered),
  // so read it once on mount too.
  useEffect(syncDuration, [syncDuration]);

  const bind = {
    ref,
    onLoadedMetadata: syncDuration,
    onDurationChange: syncDuration,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => setPlaying(false),
    onError: () => setPlaying(false),
    onTimeUpdate: () => { if (ref.current) setTime(ref.current.currentTime); },
  };

  return { bind, ref, time, duration, playing, seek, toggle };
}

export type Player = ReturnType<typeof usePlayer>;
export interface Marker { atSec: number; tone: "pass" | "fail" | "unclear"; label: string }

const VIDEO_LOAD_ERROR = "The video could not be loaded.";

/** A missing or broken recording, with the same outer shape as the player. */
export function MediaError({ onRetry, className }: { onRetry(): void; className?: string }) {
  return (
    <div className={cx(css.player, className)}>
      <div className={css.frame}>
        <p className={s.formError} role="alert">{VIDEO_LOAD_ERROR}</p>
      </div>
      <div className={css.bar}>
        <Button size="small" onClick={onRetry}>Try again</Button>
      </div>
    </div>
  );
}

/**
 * A recording and its controls in one card, like the recording in Proofed: the picture, then one bar with
 * play/pause, a track with a dot where each step starts (a failed one red, an unclear one amber), the time and
 * full screen. A dot plays from its step. Until it plays, a large play button sits on the picture.
 */
export function VideoPlayer({ player, src, poster, markers, label, className, morph }: {
  player: Player;
  src: string;
  poster?: string | null;
  markers: Marker[];
  label: string;
  className?: string;
  /** A shared view transition for the picture alone, so the bar doesn't ride along in the morph. */
  morph?: { name: string; share: string };
}) {
  const box = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [errorSrc, setErrorSrc] = useState<string | null>(null);
  const { bind, ref, time, duration, playing, seek, toggle } = player;
  const failed = errorSrc === src;

  // A removed video can otherwise keep playing after React detaches it.
  useEffect(() => {
    const video = ref.current;
    return () => video?.pause();
  }, [ref, src]);

  // Pause when the player scrolls out of view (phone layout), so nothing plays where nobody watches.
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const observer = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) video.pause(); }, { threshold: 0.2 });
    observer.observe(video);
    return () => observer.disconnect();
  }, [ref]);

  useEffect(() => {
    const sync = () => setFull(Boolean(box.current) && document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  // Full screen takes the card, picture and bar; an iPhone can only put the <video> itself full screen.
  const fullscreen = () => {
    if (document.fullscreenElement) return void document.exitFullscreen();
    if (box.current?.requestFullscreen) return void box.current.requestFullscreen().catch(() => {});
    (ref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.();
  };

  const retry = () => {
    setErrorSrc(null);
    const video = ref.current;
    if (!video) return;
    video.pause();
    video.load();
  };

  function onVideoKey(event: KeyboardEvent<HTMLDivElement>) {
    if (failed) return;
    if (event.key === " " || event.key === "k") {
      event.preventDefault();
      toggle();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      seek(time + (event.key === "ArrowLeft" ? -2 : 2));
    }
  }

  const picture = (
    <div className={css.frame} tabIndex={0} role="group" aria-label={`${label}. Space plays or pauses.`} onKeyDown={onVideoKey}>
      <video {...bind} src={src} poster={poster ?? undefined} preload="metadata" playsInline hidden={failed}
        onClick={() => { if (!failed) toggle(); }}
        onError={() => { bind.onError(); setErrorSrc(src); }} />
      {failed ? <p className={s.formError} role="alert">{VIDEO_LOAD_ERROR}</p> : !playing ? (
        <span className={css.bigPlay} aria-hidden><span><PlayIcon size={22} /></span></span>
      ) : null}
    </div>
  );

  return (
    <div ref={box} className={cx(css.player, full && css.full, className)}>
      {morph ? <ViewTransition name={morph.name} share={morph.share} default="none">{picture}</ViewTransition> : picture}
      <div className={css.bar}>
        {failed ? (
          <Button size="small" onClick={retry}>Try again</Button>
        ) : (
          <>
            <button type="button" className={css.control} onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
              {playing ? <PauseIcon /> : <PlayIcon size={15} />}
            </button>
            <Scrubber time={time} duration={duration} markers={markers} onSeek={seek} />
            <span className={css.clock}>{timecode(time)} / {timecode(duration)}</span>
            <button type="button" className={css.control} onClick={fullscreen} aria-label={full ? "Exit full screen" : "Full screen"}>
              {full ? <ExitFullscreenIcon /> : <FullscreenIcon />}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function Scrubber({ time, duration, markers, onSeek }: {
  time: number;
  duration: number;
  markers: Marker[];
  onSeek(seconds: number, play?: boolean): void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const progress = duration > 0 ? Math.min(1, time / duration) : 0;

  const seekTo = (event: PointerEvent<HTMLDivElement>) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || duration <= 0) return;
    onSeek(Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1) * duration);
  };

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (step !== undefined) onSeek(time + step);
    else if (event.key === "Home") onSeek(0);
    else if (event.key === "End") onSeek(duration);
    else return;
    event.preventDefault();
  }

  return (
    <div ref={track} className={css.scrubber} role="slider" tabIndex={0} aria-label="Playback position"
      aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)}
      aria-valuetext={`${timecode(time)} of ${timecode(duration)}`}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); seekTo(event); }}
      onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) seekTo(event); }}
      onKeyDown={onKey}>
      <span className={css.track} />
      <span className={css.fill} style={{ width: `${progress * 100}%` }} />
      {duration > 0 ? markers.map((marker, index) => (
        <button key={index} type="button" className={cx(css.dot, css[marker.tone])} title={marker.label}
          aria-label={`Play from: ${marker.label}`} tabIndex={-1}
          style={{ left: `${Math.min(100, (marker.atSec / duration) * 100)}%` }}
          onPointerDown={(event) => event.stopPropagation()} onClick={() => onSeek(marker.atSec, true)} />
      )) : null}
    </div>
  );
}

function PlayIcon({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" fill="currentColor" /></svg>;
}

function PauseIcon() {
  return <svg width={15} height={15} viewBox="0 0 24 24" aria-hidden><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" /><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" /></svg>;
}

function FullscreenIcon() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

function ExitFullscreenIcon() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3" />
    </svg>
  );
}
