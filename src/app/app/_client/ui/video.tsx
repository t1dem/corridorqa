"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cx } from "./ui";
import css from "./video.module.css";

export function timecode(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * The still of a recording; while `active` (its card is hovered) the muted video plays over it.
 * Only one card is hovered at a time, so at most one video decodes on the home grid.
 */
export function VideoPoster({ poster, src, active, className }: {
  poster: string;
  src?: string | null;
  active?: boolean;
  className?: string;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => { if (!active) setReady(false); }, [active]);
  return (
    <span className={cx(css.poster, className)}>
      <img src={poster} alt="" loading="lazy" decoding="async" draggable={false} />
      {active && src ? (
        <video className={cx(css.posterVideo, ready && css.posterVideoReady)} src={src} poster={poster}
          muted loop playsInline autoPlay preload="auto" onPlaying={() => setReady(true)} />
      ) : null}
    </span>
  );
}

/** Playback state for one <video>, shared by the player and the step timeline that seeks it. */
export function usePlayer(fallbackDuration = 0) {
  const ref = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(fallbackDuration);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);

  // timeupdate fires only ~4 times a second; while playing, follow the frame clock so the scrubber and the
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
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  }, []);

  const cycleRate = useCallback(() => {
    const video = ref.current;
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    if (video) video.playbackRate = next;
    setRate(next);
  }, [rate]);

  const bind = {
    ref,
    onLoadedMetadata: () => {
      const video = ref.current;
      if (video && Number.isFinite(video.duration)) setDuration(video.duration);
    },
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => setPlaying(false),
    onTimeUpdate: () => { if (ref.current) setTime(ref.current.currentTime); },
  };

  return { bind, ref, time, duration, playing, rate, seek, toggle, cycleRate };
}

export type Player = ReturnType<typeof usePlayer>;
export interface Marker { atSec: number; tone: "pass" | "fail" | "unclear"; label: string }

/**
 * The report's video: the recording at full height, and below it play/pause, time, a scrubber with a tick
 * for each step, speed and fullscreen. Controls sit under the picture, not over it, so they never hide the
 * part of the screen the client is checking.
 */
export function VideoPlayer({ player, src, poster, markers, label, className }: {
  player: Player;
  src: string;
  poster?: string | null;
  markers: Marker[];
  label: string;
  className?: string;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const { bind, ref, time, duration, playing, rate, seek, toggle, cycleRate } = player;

  // Pause when the player scrolls out of view (phone layout), so nothing plays where nobody watches.
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const observer = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) video.pause(); }, { threshold: 0.2 });
    observer.observe(video);
    return () => observer.disconnect();
  }, [ref]);

  const fullscreen = () => {
    const video = ref.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (frame.current?.requestFullscreen) void frame.current.requestFullscreen().catch(() => {});
    else video?.webkitEnterFullscreen?.();
  };

  function onVideoKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === " " || event.key === "k") {
      event.preventDefault();
      toggle();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      seek(time + (event.key === "ArrowLeft" ? -2 : 2));
    }
  }

  return (
    <div className={cx(css.player, className)}>
      <div ref={frame} className={css.frame} tabIndex={0} role="group" aria-label={`${label}. Space plays or pauses.`}
        onKeyDown={onVideoKey}>
        <video {...bind} src={src} poster={poster ?? undefined} preload="metadata" playsInline onClick={toggle} />
      </div>
      <div className={css.controls}>
        <button type="button" className={css.control} onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <span className={css.clock}>{timecode(time)} / {timecode(duration)}</span>
        <Scrubber time={time} duration={duration} markers={markers} onSeek={seek} />
        <button type="button" className={cx(css.control, css.rate)} onClick={cycleRate} aria-label={`Speed ${rate}×`}>
          {rate}×
        </button>
        <button type="button" className={css.control} onClick={fullscreen} aria-label="Full screen">
          <FullscreenIcon />
        </button>
      </div>
    </div>
  );
}

function Scrubber({ time, duration, markers, onSeek }: {
  time: number;
  duration: number;
  markers: Marker[];
  onSeek(seconds: number): void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const progress = duration > 0 ? Math.min(1, time / duration) : 0;

  const seekTo = (event: PointerEvent<HTMLDivElement>) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || duration <= 0) return;
    onSeek(((event.clientX - box.left) / box.width) * duration);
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
    <div ref={track} className={css.scrubber} role="slider" tabIndex={0} aria-label="Seek"
      aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)}
      aria-valuetext={`${timecode(time)} of ${timecode(duration)}`}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); seekTo(event); }}
      onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) seekTo(event); }}
      onKeyDown={onKey}>
      <span className={css.track}>
        <span className={css.fill} style={{ transform: `scaleX(${progress})` }} />
      </span>
      {duration > 0 ? markers.map((marker, index) => (
        <span key={index} className={cx(css.marker, css[marker.tone])} title={marker.label}
          style={{ left: `${Math.min(100, (marker.atSec / duration) * 100)}%` }} />
      )) : null}
      <span className={css.thumb} style={{ left: `${progress * 100}%` }} />
    </div>
  );
}

function PlayIcon() {
  return <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden><path d="M4.5 2.8v10.4L13 8z" fill="currentColor" /></svg>;
}

function PauseIcon() {
  return <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden><path d="M4 2.5h2.6v11H4zM9.4 2.5H12v11H9.4z" fill="currentColor" /></svg>;
}

function FullscreenIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden>
      <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
    </svg>
  );
}
