"use client";

import { useEffect } from "react";

let locks = 0;
let overflowBeforeLock: string | null = null;

function lockScroll() {
  const root = document.documentElement;
  if (locks === 0) {
    overflowBeforeLock = root.style.overflow;
    root.style.overflow = "hidden";
  }
  locks += 1;

  return () => {
    locks -= 1;
    if (locks > 0) return;
    root.style.overflow = overflowBeforeLock ?? "";
    overflowBeforeLock = null;
  };
}

/**
 * Keeps the page still while a modal sheet is open. html already has scrollbar-gutter: stable,
 * so hiding overflow does not move desktop content sideways.
 */
export function useScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    return lockScroll();
  }, [locked]);
}
