"use client";

import type { ReactNode } from "react";
import { FilterGroup, FilterMenu, FilterRow, tone } from "./filter-menu";

export type VideoKind = "paid" | "waiting" | "rejected";
/** No kinds means all of them. */
export interface VideoFilter { kinds: VideoKind[] }
export const NO_VIDEO_FILTER: VideoFilter = { kinds: [] };

const KINDS: { value: VideoKind; label: string; icon: ReactNode; tone: string }[] = [
  { value: "paid", label: "Paid", tone: tone.ok, icon: <><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></> },
  { value: "waiting", label: "Waiting", tone: tone.wait, icon: <path d="M10.1 2.18a10 10 0 0 1 3.8 0M13.9 21.82a10 10 0 0 1-3.8 0M17.61 3.72a10 10 0 0 1 2.69 2.7M2.18 13.9a10 10 0 0 1 0-3.8M20.28 17.61a10 10 0 0 1-2.7 2.69M21.82 10.1a10 10 0 0 1 0 3.8M3.72 6.39a10 10 0 0 1 2.7-2.69M6.39 20.28a10 10 0 0 1-2.69-2.7" /> },
  { value: "rejected", label: "Rejected", tone: tone.bad, icon: <><circle cx="12" cy="12" r="10" /><path d="m15 9-6 6M9 9l6 6" /></> },
];

/** The filter for the list of videos on Earnings: by status. */
export function VideosFilter({ filter, onChange, counts }: {
  filter: VideoFilter;
  onChange(filter: VideoFilter): void;
  /** How many videos of each kind there are, shown next to the row. */
  counts: Record<VideoKind | "all", number>;
}) {
  const toggle = (kind: VideoKind) => {
    const kinds = filter.kinds.includes(kind) ? filter.kinds.filter((entry) => entry !== kind) : [...filter.kinds, kind];
    // Every kind chosen is the same as none chosen: all videos.
    onChange({ kinds: kinds.length === KINDS.length ? [] : kinds });
  };

  return (
    <FilterMenu active={filter.kinds.length > 0} onClear={() => onChange(NO_VIDEO_FILTER)}>
      <FilterGroup label="Status">
        <FilterRow checked={filter.kinds.length === 0} onClick={() => onChange(NO_VIDEO_FILTER)} label="All" count={counts.all}
          icon={<><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" /></>} />
        {KINDS.map(({ value, label, icon, tone: color }) => (
          <FilterRow key={value} checked={filter.kinds.includes(value)} onClick={() => toggle(value)} label={label}
            count={counts[value]} icon={icon} tone={color} />
        ))}
      </FilterGroup>
    </FilterMenu>
  );
}
