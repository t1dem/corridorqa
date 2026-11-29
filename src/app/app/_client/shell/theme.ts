/*
 * Workspace theme. The choice is per device (localStorage), like Linear's interface theme.
 * The resolved theme lives on <html data-app-theme>, so the beforeInteractive script in the root layout
 * can set it before the first paint and dark mode doesn't flash white.
 */

export type ThemePref = "light" | "dark" | "system";

const KEY = "corridorqa.theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Runs before hydration; keep it in sync with applyTheme below. */
export const THEME_SCRIPT = `try{var p=localStorage.getItem("${KEY}")||"light";var d=p==="dark"||(p==="system"&&matchMedia("${DARK_QUERY}").matches);document.documentElement.dataset.appTheme=d?"dark":"light"}catch(e){}`;

export function readThemePref(): ThemePref {
  const value = window.localStorage.getItem(KEY);
  return value === "dark" || value === "system" ? value : "light";
}

export function applyTheme(pref: ThemePref = readThemePref()) {
  const dark = pref === "dark" || (pref === "system" && window.matchMedia(DARK_QUERY).matches);
  document.documentElement.dataset.appTheme = dark ? "dark" : "light";
}

export function saveThemePref(pref: ThemePref) {
  window.localStorage.setItem(KEY, pref);
  applyTheme(pref);
}

/** Keeps "system" in step with the OS switching between light and dark. */
export function watchSystemTheme() {
  const media = window.matchMedia(DARK_QUERY);
  const onChange = () => applyTheme();
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
