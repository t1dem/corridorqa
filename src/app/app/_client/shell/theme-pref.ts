"use client";

import { useCallback, useEffect, useState } from "react";
import { readThemePref, saveThemePref, type ThemePref } from "./theme";

/* Kept out of theme.ts, which the server layout imports for its pre-paint script and so can't hold hooks. */

export const THEMES = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
] as const satisfies readonly { value: ThemePref; label: string }[];

/** The stored choice and a setter. Dark on the server; the page itself is already themed by the layout script. */
export function useThemePref() {
  const [theme, setTheme] = useState<ThemePref>("dark");
  useEffect(() => setTheme(readThemePref()), []);
  const choose = useCallback((next: ThemePref) => {
    setTheme(next);
    saveThemePref(next);
  }, []);
  return [theme, choose] as const;
}
